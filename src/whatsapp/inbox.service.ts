import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { InboundMessage } from './inbound-message.schema.js';
import type { WebhookPayload } from './webhook.schema.js';

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  constructor(
    @InjectModel(InboundMessage.name)
    private readonly messages: Model<InboundMessage>,
  ) {}

  /**
   * Stores each message once. An atomic upsert keyed by wamid with $setOnInsert
   * means a repeat delivery of the same message changes nothing, so Meta's
   * retries never create duplicates. Returns how many new messages were stored.
   */
  async ingest(payload: WebhookPayload, ownPhoneNumberId: string): Promise<number> {
    let stored = 0;
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.field !== 'messages') continue;
        const { value } = change;
        if (value.metadata?.phone_number_id !== ownPhoneNumberId) continue;
        for (const st of value.statuses ?? []) {
          if (st.status === 'failed') {
            // Error codes only: no recipient ids or message content in logs.
            this.logger.warn('WhatsApp reported a failed delivery', {
              codes: (st.errors ?? []).map((e) => e.code),
              title: st.errors?.[0]?.title,
            });
          }
        }
        const names = new Map(
          (value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]),
        );
        for (const m of value.messages ?? []) {
          const result = await this.messages.updateOne(
            { wamid: m.id },
            {
              $setOnInsert: {
                wamid: m.id,
                waId: m.from,
                profileName: names.get(m.from) ?? null,
                type: m.type,
                body: m.text?.body ?? null,
                payload: m,
                status: 'received',
                attempts: 0,
                lockedAt: null,
                receivedAt: new Date(),
                processedAt: null,
              },
            },
            { upsert: true },
          );
          if (result.upsertedCount > 0) stored++;
        }
      }
    }
    if (stored > 0) this.logger.log('Inbound messages stored', { count: stored });
    return stored;
  }
}
