# SabiMarket: Technical Documentation

## 1. What it is

A WhatsApp-only service for Uyo.

- **Vendor** sends a message or voice note: "I sell human hair wigs, ₦5k to ₦40k, Abak Road". They are listed. No login, no storefront.
- **Buyer** sends text, a voice note or a photo. The bot replies with the top 3 matching vendors and tracked links to chat with them.
- **Missed demand:** every search that finds nothing is logged. Vendors can pay to see what Uyo wants and cannot find.
- **Revenue:** weekly or monthly vendor subscription, justified by lead counts from tracked links.

## 2. Architecture

```
WhatsApp user
   │  message
   ▼
Meta Cloud API ──webhook POST (signed)──► NestJS app
                                           │ 1. verify X-Hub-Signature-256
                                           │ 2. validate payload (zod)
                                           │ 3. INSERT inbound_messages ON CONFLICT (wamid) DO NOTHING
                                           │ 4. return 200 immediately
                                           ▼
                                      Postgres (inbox table = the queue)
                                           │
                              worker (NOT BUILT YET) claims 'received' rows
                                 ├─ voice → speech-to-text
                                 ├─ photo → vision model → description
                                 ├─ text  → intent model (register / search / other)
                                 └─ search → filter + vector retrieve + rerank → top 3
                                           │
                                           ▼
                              WhatsappClient.sendText ──► Meta Graph API ──► user
```

Design choices and why:

- **Persist first, process later (inbox pattern).** Meta retries deliveries that are not acknowledged quickly and can deliver the same message twice. A unique `wamid` makes duplicates harmless, and the stored row survives a crash.
- **Postgres as the queue** (claim rows with `FOR UPDATE SKIP LOCKED`). Avoids running Redis for a pilot. Move to BullMQ only if throughput demands it.
- **One outbound message per search** (all 3 results in one text) to stay inside Meta's free service allowance and cut cost.
- **No self-hosted LLM.** At pilot volume a hosted API costs less than a GPU.

## 3. Stack

| Concern | Choice |
|---|---|
| Framework | NestJS 12 (ESM, Express adapter), TypeScript strict |
| DB | PostgreSQL (+ `pgvector` when search is built) via TypeORM, hand-written SQL migrations |
| Config | `@nestjs/config` + zod; boot fails if any required variable is missing |
| Rate limiting | `@nestjs/throttler` (60/min per IP globally; webhook and health exempt) |
| Tests | Vitest + supertest |
| Lint | oxlint |
| Package manager | pnpm |

## 4. Repository layout

```
src/
  main.ts                      bootstrap: rawBody on, JSON logs, shutdown hooks
  app.module.ts                config, throttler, TypeORM, modules
  config/env.ts                zod schema for all env vars
  database/
    migrations/…initial.ts     schema
    migrate.ts                 release-step migration runner
  whatsapp/
    whatsapp.controller.ts     GET verify handshake, POST signed delivery
    signature.guard.ts         HMAC-SHA256 check, constant-time compare
    webhook.schema.ts          zod schema of Meta's payload
    inbox.service.ts           idempotent persist of inbound messages
    inbound-message.entity.ts
    whatsapp-client.service.ts outbound text via Graph API
  health/health.controller.ts  /health (liveness), /ready (DB)
docs/TECHNICAL.md              this file
```

## 5. Data model

All timestamps are `timestamptz` (UTC). Money is integer **kobo**, never floats.

| Table | Purpose | Key points |
|---|---|---|
| `inbound_messages` | Inbox of every WhatsApp message | `wamid` UNIQUE; `status` received → processing → done / failed; raw `payload` jsonb |
| `vendors` | One row per vendor | `wa_id` UNIQUE; `status` active / paused / removed |
| `listings` | What a vendor sells | `price_min_kobo` / `price_max_kobo` bigint (arrive as strings via `pg`); `available`, `confirmed_at` for freshness |
| `search_events` | Every buyer search | `result_count = 0` rows (partial index) are the missed-demand log |

Added when search is built: an `embedding vector(N)` column on `listings` plus an HNSW index. `N` depends on the embedding model chosen (see §10), so it is deliberately not guessed here. Also to add: `lead_links` (tracked redirects), `subscriptions`, `consents`.

## 6. WhatsApp setup (Meta Cloud API)

1. Create a Meta developer account and a Business portfolio, then an app of type Business with the WhatsApp product.
2. **Build phase:** use the free test number Meta creates. It can message at most 5 pre-verified recipient numbers (you, a co-dev, 2 vendors, 1 buyer).
3. **Pilot phase:** add a real business number (it must receive Meta's verification code by SMS or call and must not be registered in a normal WhatsApp app). Meta charges nothing for the number itself, only per-message fees. Test whether a Gramvoice virtual number receives the code before considering Twilio. Business verification and display-name approval take days, so start early.
4. Create a **system user** and generate a permanent access token with `whatsapp_business_messaging` and `whatsapp_business_management`. Do not use the 24-hour temporary token in production.
5. Set the webhook: callback URL `https://<your-domain>/webhooks/whatsapp`, verify token = your `WHATSAPP_VERIFY_TOKEN`, subscribe to the `messages` field.
6. Webhooks need a public HTTPS URL. For local work use a tunnel (for example `cloudflared` or `ngrok`).
7. Switch the app to Live mode (needs a privacy policy URL) so people outside the allowlist can message the number.

Twilio (only if Meta direct is impossible): billing is on top of Meta's fees; trial accounts are believed to be limited to the sandbox and need an upgrade to register a production sender. **Verify on Twilio's site before relying on this.**

### Messaging rules that shape the design

- A user's message opens a **24-hour window** in which free-form replies are allowed.
- Outside it, only **approved templates** may be sent (the weekly "still available?" ping).
- Replies to Nigerian users and templates are billed per Meta's rate card. Sources conflicted on exact rates, so **check Meta's official pricing page** before budgeting.

## 7. Configuration

All variables are required (except `NODE_ENV`, `PORT`). The app exits at boot if any is missing or malformed.

| Variable | Notes |
|---|---|
| `DATABASE_URL` | Postgres URL |
| `WHATSAPP_VERIFY_TOKEN` | ≥16 chars, your own random value |
| `WHATSAPP_APP_SECRET` | ≥16 chars, from App settings > Basic |
| `WHATSAPP_ACCESS_TOKEN` | permanent system-user token |
| `WHATSAPP_PHONE_NUMBER_ID` | digits; events for other numbers are ignored |
| `WHATSAPP_GRAPH_API_VERSION` | e.g. `v23.0`; copy the current one from Meta's dashboard |

Secrets come from the environment or a secret manager. `.env` is git-ignored.

## 8. Run locally

```bash
pnpm install
cp .env.example .env     # fill in
createdb sabimarket      # your own Postgres credentials
pnpm build && pnpm db:migrate
pnpm start:dev
curl localhost:3000/health   # {"status":"ok"}
curl localhost:3000/ready    # {"status":"ok"} when the DB is reachable
```

Verify the handshake:
`curl "localhost:3000/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=123"` returns `123`.

Migrations are a **release step**, not run at boot, so several instances never race.

## 9. Security

Implemented:

- Webhook POST is rejected (401) without a valid HMAC-SHA256 signature over the **raw** body; comparison is constant-time. Verify token is also compared in constant time.
- Payload validated with zod (sender id format, size limits); malformed signed payloads get 400.
- Events addressed to a different phone number id are ignored.
- Idempotent ingest: duplicates cannot create rows.
- Config fails closed; no default secrets anywhere.
- Logs are JSON, contain counts and status codes only, never message text, phone numbers or tokens.
- Outbound client validates recipient and length, uses a 10 s timeout, never logs the token.

To do with the features that need them:

- Treat all message text and **photo/voice content as untrusted input to the LLM** (prompt injection): the model's output may only select an intent and fill typed fields, and never triggers actions directly. Validate its JSON with zod before use.
- Per-sender rate limit in the worker (a flood of messages from one number must not run up model costs).
- Admin page behind real authentication (`@nestjs/authentication`), never a shared password in code.
- Nigeria Data Protection Act: collect only what is needed (wa_id, optional name, listing details), record consent at first contact, provide a "delete my data" command, and keep retention short for raw payloads, voice notes and photos.
- Tracked-link redirects must only redirect to `wa.me` links built server-side from stored vendor ids, never to a user-supplied URL.

## 10. Roadmap and what is blocked

| Step | Status | Blocker |
|---|---|---|
| Scaffold, config, schema, signed webhook, inbox, health | Done | - |
| Meta app + number + token + webhook registration | **You** | Needs your Meta account and a number |
| Inbox worker (claim with `SKIP LOCKED`, retries, dead-letter, per-sender limit) | Next, no external dependency | - |
| Vendor onboarding conversation | Needs LLM | LLM provider + API key |
| Voice notes | Needs STT | STT provider + key, tested on real Uyo Pidgin |
| Photo search | Needs vision model | same LLM provider |
| Vector search | Needs embeddings | embedding model choice fixes the vector dimension |
| Lead tracking (`lead_links`, redirect endpoint) | Buildable now | - |
| Freshness ("still available?" template) | Needs Meta template approval | approved template |
| Billing | Needs Paystack or Flutterwave account | account + keys |
| Admin page + missed-demand view | Buildable after auth | - |

**Decisions needed from you:** which LLM provider for intent and vision, which speech-to-text, which embedding model, and where it is hosted. Nothing above will be faked while these are open; the features stay absent until real providers are wired in.

Suggested LLM tests before choosing: 20 real Uyo photos, 20 Pidgin voice notes, 20 casual vendor registrations. Measure accuracy and cost per request, then pick.

## 11. Cost (pilot, estimates)

Model and Meta prices change and were not all verified; treat as order of magnitude.

- Hosting: one small VPS with Postgres, or an existing server.
- Messages: keep one outbound message per search. The weekly template pings are the main cost driver if Meta bills them as marketing.
- Models: hosted API, small multimodal model. Measure real token use before budgeting.
- Roughly ₦10,000 to ₦60,000 per month for about 1,000 searches and 100 vendors was the earlier estimate; revisit after measuring.

## 12. Testing

- `pnpm test`: unit and controller tests (signature accept/reject, verify handshake, malformed payload, env fail-closed). Test doubles live only in `*.spec.ts`.
- **Not yet tested against a real Postgres**: the migration and `InboxService` SQL (insert, duplicate wamid returns 0 stored). Run `pnpm db:migrate` on a real database and add an integration test before the pilot.
- Before pilot: send real WhatsApp messages end to end, replay the same delivery twice, and send a tampered body.

## 13. Operations

- `NODE_ENV=production`, `pnpm build`, `node dist/main.js`, behind HTTPS reverse proxy (Caddy or nginx). If proxied, set Express `trust proxy` so rate limits see client IPs.
- `GET /health` for liveness, `GET /ready` for readiness.
- Back up Postgres daily; the vendor and listing data is the asset.
- Keep a pre-recorded demo and a web-chat fallback for the hackathon in case WhatsApp setup fails on the day.
