import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { InboundMessage } from './inbound-message.entity.js';
import type { WebhookPayload } from './webhook.schema.js';

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  constructor(
    @InjectRepository(InboundMessage)
    private readonly messages: Repository<InboundMessage>,
  ) {}

  /**
   * Stores each message once. A repeat delivery of the same wamid is a no-op
   * (ON CONFLICT DO NOTHING), so Meta's retries never create duplicates.
   * Returns how many new rows were stored.
   */
  async ingest(payload: WebhookPayload, ownPhoneNumberId: string): Promise<number> {
    let stored = 0;
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.field !== 'messages') continue;
        const { value } = change;
        if (value.metadata?.phone_number_id !== ownPhoneNumberId) continue;
        const names = new Map(
          (value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]),
        );
        for (const m of value.messages ?? []) {
          const result = await this.messages
            .createQueryBuilder()
            .insert()
            .into(InboundMessage)
            .values({
              wamid: m.id,
              waId: m.from,
              profileName: names.get(m.from) ?? null,
              type: m.type,
              body: m.text?.body ?? null,
              payload: m,
            })
            .orIgnore()
            .returning('id')
            .execute();
          // RETURNING yields a row only when the insert happened (not on a duplicate wamid).
          if (Array.isArray(result.raw) && result.raw.length > 0) stored++;
        }
      }
    }
    if (stored > 0) this.logger.log('Inbound messages stored', { count: stored });
    return stored;
  }
}
