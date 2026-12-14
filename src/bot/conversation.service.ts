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
    let reply: string;
    if (text === null) {
      reply = 'Please send text, a voice note or a photo.';
    } else {
      const intent = await this.ai.classify(text);
      reply = await this.respond(intent, text, msg);
    }

    const showNotice = contact !== null && contact.noticeSentAt === null;
    await this.wa.sendText(waId, showNotice ? `${reply}\n\n${NOTICE}` : reply);
    if (showNotice) await this.contacts.updateOne({ waId }, { $set: { noticeSentAt: new Date() } });
  }

  /** Last-resort reply when a message keeps failing. */
  async sendFallback(waId: string): Promise<void> {
    await this.wa.sendText(waId, FALLBACK);
  }

  private async respond(intent: Intent, text: string, msg: InboundMessage): Promise<string> {
    switch (intent.intent) {
      case 'register_vendor': {
        if (!intent.itemDescription || intent.keywords.length === 0) {
          return 'Tell me what you sell, your price and where you are. Example: "I sell human hair wigs, ₦5k to ₦40k, Abak Road".';
        }
        await this.vendors.register(msg.waId, msg.profileName, intent, msg.wamid);
        return `You're listed: ${clean(intent.itemDescription, 120)}. Buyers searching for it will now see you. Send another message to add more items.`;
      }
      case 'search': {
        const hits = await this.vendors.search(msg.waId, intent, text, msg.wamid);
        if (hits.length === 0) {
          return `I couldn't find a vendor for that yet. I've noted it so vendors can see what people want.`;
        }
        return this.formatHits(hits);
      }
      case 'help':
        return HELP;
      default:
        return HELP;
    }
  }

  private formatHits(hits: SearchHit[]): string {
    const base = this.config.get('PUBLIC_BASE_URL', { infer: true });
    const lines = hits.map((h, i) => {
      const meta = [h.area, priceText(h.priceMinKobo, h.priceMaxKobo)].filter(Boolean).join(' · ');
      return `${i + 1}. ${h.vendorName}${meta ? ` (${meta})` : ''}\n${h.description}\nChat: ${base}/l/${h.link}`;
    });
    return `Found ${hits.length} vendor${hits.length > 1 ? 's' : ''}:\n\n${lines.join('\n\n')}`;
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
