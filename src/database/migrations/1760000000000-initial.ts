import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Initial1760000000000 implements MigrationInterface {
  name = 'Initial1760000000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);

    // Inbox: every WhatsApp message is stored once (wamid unique) before any processing.
    await q.query(`
      CREATE TABLE inbound_messages (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        wamid         text NOT NULL UNIQUE,
        wa_id         text NOT NULL,
        profile_name  text,
        type          text NOT NULL,
        body          text,
        payload       jsonb NOT NULL,
        status        text NOT NULL DEFAULT 'received'
                      CHECK (status IN ('received','processing','done','failed')),
        received_at   timestamptz NOT NULL DEFAULT now(),
        processed_at  timestamptz
      )`);
    await q.query(`CREATE INDEX inbound_messages_status_idx ON inbound_messages (status, received_at)`);

    await q.query(`
      CREATE TABLE vendors (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        wa_id       text NOT NULL UNIQUE,
        name        text,
        category    text,
        area        text,
        status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','removed')),
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      )`);

    // Prices are integer kobo (never floats).
    await q.query(`
      CREATE TABLE listings (
        id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        vendor_id        uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
        description      text NOT NULL,
        price_min_kobo   bigint CHECK (price_min_kobo >= 0),
        price_max_kobo   bigint CHECK (price_max_kobo >= price_min_kobo),
        available        boolean NOT NULL DEFAULT true,
        confirmed_at     timestamptz NOT NULL DEFAULT now(),
        created_at       timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX listings_vendor_idx ON listings (vendor_id)`);

    // Every search, including empty ones: the missed-demand log.
    await q.query(`
      CREATE TABLE search_events (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        buyer_wa_id   text NOT NULL,
        query_text    text NOT NULL,
        result_count  integer NOT NULL CHECK (result_count >= 0),
        created_at    timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX search_events_empty_idx ON search_events (created_at) WHERE result_count = 0`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS search_events, listings, vendors, inbound_messages`);
  }
}
