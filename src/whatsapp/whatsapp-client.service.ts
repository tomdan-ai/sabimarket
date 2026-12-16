import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

/** Sends outbound messages through the WhatsApp Cloud API. */
const GRAPH_ORIGIN = 'https://graph.facebook.com';

@Injectable()
export class WhatsappClient {
  private readonly logger = new Logger(WhatsappClient.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  private get origin(): string {
    return (this.config.get('WHATSAPP_API_BASE_URL', { infer: true }) ?? GRAPH_ORIGIN).replace(/\/$/, '');
  }

  /** Free-form text; only valid inside the 24h window after the user's last message. */
  async sendText(toWaId: string, body: string): Promise<{ wamid: string }> {
    if (!/^\d{5,20}$/.test(toWaId)) throw new Error('Invalid recipient');
    if (body.length === 0 || body.length > 4096) throw new Error('Invalid message length');
    return this.postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toWaId,
      type: 'text',
      text: { body, preview_url: false },
    });
  }

  /** Sends a product image by WhatsApp media ID. */
  async sendImage(toWaId: string, mediaId: string, caption?: string): Promise<{ wamid: string }> {
    if (!/^\d{5,20}$/.test(toWaId)) throw new Error('Invalid recipient');
    return this.postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toWaId,
      type: 'image',
      image: { id: mediaId, ...(caption ? { caption: caption.slice(0, 1024) } : {}) },
    });
  }

  private async postMessage(payload: Record<string, unknown>): Promise<{ wamid: string }> {
    const version = this.config.get('WHATSAPP_GRAPH_API_VERSION', { infer: true });
    const phoneId = this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true });
    const res = await fetch(`${this.origin}/${version}/${phoneId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true })}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      this.logger.error('WhatsApp send failed', { status: res.status });
      throw new Error(`WhatsApp send failed with status ${res.status}`);
    }
    const json = (await res.json()) as { messages?: { id: string }[] };
    const wamid = json.messages?.[0]?.id;
    if (!wamid) throw new Error('WhatsApp send returned no message id');
    return { wamid };
  }

  /** Downloads a media file (voice note, photo) that a user sent. Size-capped. */
  async downloadMedia(mediaId: string, maxBytes: number): Promise<{ data: Buffer; mimeType: string }> {
    if (!/^\d{5,40}$/.test(mediaId)) throw new Error('Invalid media id');
    const version = this.config.get('WHATSAPP_GRAPH_API_VERSION', { infer: true });
    const headers = { Authorization: `Bearer ${this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true })}` };

    const metaRes = await fetch(`${this.origin}/${version}/${mediaId}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!metaRes.ok) throw new Error(`Media lookup failed with status ${metaRes.status}`);
    const meta = (await metaRes.json()) as { url?: string; mime_type?: string; file_size?: number };
    if (!meta.url || !meta.mime_type) throw new Error('Media lookup returned no url');
    // Plain http is only possible when the API origin was overridden for local simulation.
    if (new URL(meta.url).protocol !== 'https:' && this.origin === GRAPH_ORIGIN) throw new Error('Media url is not https');
    if (meta.file_size !== undefined && meta.file_size > maxBytes) throw new Error('Media too large');

    const fileRes = await fetch(meta.url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!fileRes.ok) throw new Error(`Media download failed with status ${fileRes.status}`);
    const data = Buffer.from(await fileRes.arrayBuffer());
    if (data.length > maxBytes) throw new Error('Media too large');
    return { data, mimeType: meta.mime_type.split(';')[0].trim() };
  }
}
