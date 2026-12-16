import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { z } from 'zod';
import { AiService } from '../ai/ai.service.js';
import type { Intent } from '../ai/ai.schemas.js';
import type { Env } from '../config/env.js';
import { Contact } from '../database/schemas.js';
import { InboundMessage } from '../whatsapp/inbound-message.schema.js';
import { WhatsappClient } from '../whatsapp/whatsapp-client.service.js';
import { VendorsService, clean, type SearchHit } from './vendors.service.js';

const NOTICE =
  'SabiMarket stores your WhatsApp number and what you send, to match buyers with vendors. Reply DELETE MY DATA any time to erase it.';
const HELP =
  'SabiMarket helps you find vendors in Uyo.\n• To find something: send what you want (text, voice note or photo).\n• To sell: send what you sell, your price and your area (text or voice note).\n• Reply DELETE MY DATA to erase your data.';
export const FALLBACK = "Sorry, I couldn't process that. Please send it again as a short text message.";
const MAX_VOICE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const PER_MINUTE_LIMIT = 15;
const PER_DAY_LIMIT = 300;

const mediaSchema = z.object({ id: z.string(), mime_type: z.string().optional() });
const DELETE_RE = /^\s*(delete my data|delete data|delete)\s*[.!]?\s*$/i;

const naira = (kobo: number) => '₦' + (kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 0 });

function priceText(min: number | null, max: number | null): string {
  if (min === null && max === null) return '';
  if (min !== null && max !== null && min !== max) return `${naira(min)} - ${naira(max)}`;
  return naira((min ?? max) as number);
}

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly ai: AiService,
    private readonly wa: WhatsappClient,
    private readonly vendors: VendorsService,
    @InjectModel(Contact.name) private readonly contacts: Model<Contact>,
    @InjectModel(InboundMessage.name) private readonly inbox: Model<InboundMessage>,
  ) {}

  /** Handles one inbound message end to end and sends at most one reply. Throws on transient failure so the worker retries. */
  async handle(msg: InboundMessage): Promise<void> {
    const waId = msg.waId;

    if (await this.overLimit(waId)) {
      this.logger.warn('Sender over rate limit; message dropped');
      return;
    }

    const contact = await this.contacts.findOneAndUpdate(
      { waId },
      { $setOnInsert: { waId, firstSeenAt: new Date(), noticeSentAt: null } },
      { upsert: true, returnDocument: 'after' },
    );

    if (msg.type === 'text' && msg.body && DELETE_RE.test(msg.body)) {
      await this.eraseAll(waId, msg.wamid);
      await this.wa.sendText(waId, 'Done. Your data has been erased.');
      return;
    }

    const text = await this.toText(msg);
    this.logger.log({ event: 'conversation.inbound', type: msg.type, text: text ? text.slice(0, 120) : null });
    let reply: string;
    let imageHits: SearchHit[] = [];
    if (text === null) {
      reply = 'Please send text, a voice note or a photo.';
    } else {
      const intent = await this.ai.classify(text);
      const res = await this.respond(intent, text, msg);
      reply = res.reply;
      imageHits = res.imageHits;
    }

    const showNotice = contact !== null && contact.noticeSentAt === null;
    await this.wa.sendText(waId, showNotice ? `${reply}\n\n${NOTICE}` : reply);
    if (showNotice) await this.contacts.updateOne({ waId }, { $set: { noticeSentAt: new Date() } });

    for (const hit of imageHits) {
      if (!hit.imageMediaId) continue;
      const price = priceText(hit.priceMinKobo, hit.priceMaxKobo);
      const caption = `${hit.vendorName}${price ? ` · ${price}` : ''} — ${hit.description}`;
      try {
        await this.wa.sendImage(waId, hit.imageMediaId, caption);
      } catch (err) {
        this.logger.warn({ event: 'whatsapp.sendImage.failed', mediaId: hit.imageMediaId, error: (err as Error).message });
      }
    }
  }

  /** Last-resort reply when a message keeps failing. */
  async sendFallback(waId: string): Promise<void> {
    await this.wa.sendText(waId, FALLBACK);
  }

  private async respond(intent: Intent, text: string, msg: InboundMessage): Promise<{ reply: string; imageHits: SearchHit[] }> {
    switch (intent.intent) {
      case 'register_vendor': {
        if (!intent.itemDescription || intent.keywords.length === 0) {
          const fallback =
            'Tell me what you sell, your price and where you are. Example: "I sell human hair wigs, ₦5k to ₦40k, Abak Road".';
          const reply = await this.ai.generateReply({
            userText: text,
            outcome: 'The user wants to list an item as a vendor, but we need more details (what they sell, price, and area in Uyo). Ask them naturally.',
            fallback,
          });
          return { reply, imageHits: [] };
        }
        const imageMediaId = msg.type === 'image' ? mediaSchema.safeParse((msg.payload as Record<string, unknown>).image).data?.id ?? null : null;
        await this.vendors.register(msg.waId, msg.profileName, intent, msg.wamid, imageMediaId);
        const fallback = `You're listed: ${clean(intent.itemDescription, 120)}. Buyers searching for it will now see you. Send another message to add more items.`;
        const reply = await this.ai.generateReply({
          userText: text,
          outcome: `Vendor listing saved: "${clean(intent.itemDescription, 120)}". Confirm warmly and let them know buyers can now find them and they can send more items anytime.`,
          fallback,
        });
        return { reply, imageHits: [] };
      }
      case 'search': {
        const hits = await this.vendors.search(msg.waId, intent, text, msg.wamid);
        if (hits.length === 0) {
          const fallback = `I couldn't find a vendor for that yet. I've noted it so vendors can see what people want.`;
          const reply = await this.ai.generateReply({
            userText: text,
            outcome: 'No matching vendors found yet. Let the buyer know warmly that we noted their request and they can try describing it differently or check back soon.',
            fallback,
          });
          return { reply, imageHits: [] };
        }
        const formatted = this.formatHits(hits);
        const reply = await this.ai.generateReply({
          userText: text,
          outcome: `Found ${hits.length} matching vendor(s). Present these results naturally and include the exact vendor names, prices/areas, and Chat links verbatim:\n\n${formatted}`,
          fallback: formatted,
        });
        return { reply, imageHits: hits.filter((h) => h.imageMediaId !== null) };
      }
      case 'help': {
        const vendor = await this.vendors.findByWaId(msg.waId);
        const profileNote = vendor
          ? `\nNote: This user is registered as a vendor. Business name: "${vendor.name ?? 'not set'}", Area: "${vendor.area ?? 'not set'}", Active listings: ${vendor.listingCount}. If they are asking about their own business/profile, answer directly using these details.`
          : '';
        const reply = await this.ai.generateReply({
          userText: text,
          outcome: `The user is asking a question or asking how SabiMarket works. Explain naturally:\n${HELP}${profileNote}`,
          fallback: HELP,
        });
        return { reply, imageHits: [] };
      }
      default: {
        const vendor = await this.vendors.findByWaId(msg.waId);
        const profileNote = vendor
          ? `\nNote: This user is registered as a vendor. Business name: "${vendor.name ?? 'not set'}", Area: "${vendor.area ?? 'not set'}", Active listings: ${vendor.listingCount}.`
          : '';
        const reply = await this.ai.generateReply({
          userText: text,
          outcome: `The user sent a greeting or casual message. Respond warmly as SabiMarket in Uyo, and invite them to tell you what they want to buy or sell (text, voice note, or photo).${profileNote}`,
          fallback: HELP,
        });
        return { reply, imageHits: [] };
      }
    }
  }

  private formatHits(hits: SearchHit[]): string {
    const byVendor = new Map<string, { vendorName: string; area: string | null; waId: string; items: SearchHit[] }>();
    for (const h of hits) {
      const existing = byVendor.get(h.waId);
      if (existing) existing.items.push(h);
      else byVendor.set(h.waId, { vendorName: h.vendorName, area: h.area, waId: h.waId, items: [h] });
    }
    const groups = [...byVendor.values()];
    const lines = groups.map((g, i) => {
      const header = `${i + 1}. ${g.vendorName}${g.area ? ` (${g.area})` : ''}`;
      const items = g.items.map((h) => {
        const price = priceText(h.priceMinKobo, h.priceMaxKobo);
        return `• ${h.description}${price ? ` (${price})` : ''}`;
      });
      return `${header}\n${items.join('\n')}\nChat: https://wa.me/${g.waId}`;
    });
    return `Found ${groups.length} vendor${groups.length > 1 ? 's' : ''}:\n\n${lines.join('\n\n')}`;
  }

  /** Normalises text, voice and photo messages to text. Returns null for unsupported types. */
  private async toText(msg: InboundMessage): Promise<string | null> {
    const payload = msg.payload as Record<string, unknown>;
    if (msg.type === 'text') return msg.body && msg.body.trim() ? msg.body : null;

    if (msg.type === 'audio') {
      const media = mediaSchema.safeParse(payload.audio);
      if (!media.success) return null;
      const file = await this.wa.downloadMedia(media.data.id, MAX_VOICE_BYTES);
      const text = await this.ai.transcribe(file.data, file.mimeType);
      return text || null;
    }

    if (msg.type === 'image') {
      const media = mediaSchema.safeParse(payload.image);
      if (!media.success) return null;
      const file = await this.wa.downloadMedia(media.data.id, MAX_IMAGE_BYTES);
      const description = await this.ai.describeImage(file.data, file.mimeType);
      const caption = z.object({ caption: z.string().max(1000).optional() }).safeParse(payload.image);
      return `[photo: ${description}] ${caption.success ? (caption.data.caption ?? '') : ''}`.trim();
    }
    return null;
  }

  private async overLimit(waId: string): Promise<boolean> {
    const now = Date.now();
    const [minute, day] = await Promise.all([
      this.inbox.countDocuments({ waId, receivedAt: { $gte: new Date(now - 60_000) } }),
      this.inbox.countDocuments({ waId, receivedAt: { $gte: new Date(now - 86_400_000) } }),
    ]);
    return minute > PER_MINUTE_LIMIT || day > PER_DAY_LIMIT;
  }

  private async eraseAll(waId: string, currentWamid: string): Promise<void> {
    await this.vendors.eraseAll(waId);
    await this.inbox.deleteMany({ waId, wamid: { $ne: currentWamid } });
    // The current message's content is wiped but the id stays so a retry is not reprocessed as new.
    await this.inbox.updateOne({ wamid: currentWamid }, { $set: { body: null, payload: {}, profileName: null } });
    await this.contacts.deleteOne({ waId });
  }
}
