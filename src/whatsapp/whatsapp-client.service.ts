import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

/** Sends outbound messages through the WhatsApp Cloud API. */
@Injectable()
export class WhatsappClient {
  private readonly logger = new Logger(WhatsappClient.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  /** Free-form text; only valid inside the 24h window after the user's last message. */
  async sendText(toWaId: string, body: string): Promise<{ wamid: string }> {
    if (!/^\d{5,20}$/.test(toWaId)) throw new Error('Invalid recipient');
    if (body.length === 0 || body.length > 4096) throw new Error('Invalid message length');

    const version = this.config.get('WHATSAPP_GRAPH_API_VERSION', { infer: true });
    const phoneId = this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true });
    const res = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true })}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toWaId,
        type: 'text',
        text: { body, preview_url: false },
      }),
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
}
