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
                                           │ 3. upsert inbound_messages by wamid ($setOnInsert)
                                           │ 4. return 200 immediately
                                           ▼
                                      MongoDB (inbound_messages = the queue)
                                           │
                              InboxWorker claims 'received' rows (atomic, retried, poison → failed)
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
- **MongoDB as the queue.** The worker claims the oldest `received` message with an atomic `findOneAndUpdate({status:'received'} → 'processing')`, so two workers never take the same message. Avoids running Redis for a pilot. Move to BullMQ only if throughput demands it.
- **Document model.** A vendor and its listings are one document (listings embedded), because they are always read together and a vendor has few of them. Inbound messages and search events are separate, append-heavy collections.
- **One outbound message per search** (all 3 results in one text) to stay inside Meta's free service allowance and cut cost.
- **No self-hosted LLM.** At pilot volume a hosted API costs less than a GPU.

## 3. Stack

| Concern | Choice |
|---|---|
| Framework | NestJS 12 (ESM, Express adapter), TypeScript strict |
| DB | MongoDB via Mongoose (`@nestjs/mongoose`); schema-level unique and partial indexes |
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
    schemas.ts                 Vendor (embedded listings) and SearchEvent schemas
    vendors.module.ts          registers them so indexes build at boot
  whatsapp/
    whatsapp.controller.ts     GET verify handshake, POST signed delivery
    signature.guard.ts         HMAC-SHA256 check, constant-time compare
    webhook.schema.ts          zod schema of Meta's payload
    inbox.service.ts           idempotent persist of inbound messages
    inbound-message.schema.ts
    whatsapp-client.service.ts outbound text via Graph API
  ai/                          OpenAI wrapper: classify (strict JSON schema, zod-validated), describeImage, transcribe
  bot/
    inbox-worker.service.ts    polling worker: claim, 3 attempts, stale-lock recovery, fallback reply
    conversation.service.ts    consent notice, DELETE MY DATA, text/voice/photo → text, intent routing, replies
    vendors.service.ts         register (retry-safe), text search + ranking, tracked links, erase
    leads.controller.ts        GET /l/:token → count click → 302 to wa.me/<vendor>
  health/health.controller.ts  /health (liveness), /ready (DB)
docs/TECHNICAL.md              this file
```

## 5. Data model

Timestamps are BSON dates (UTC). Money is integer **kobo** (JS safe integers, validated), never floats.

| Collection | Purpose | Key points |
|---|---|---|
| `inbound_messages` | Inbox of every WhatsApp message | `wamid` unique index; `status` received → processing → done / failed; index `(status, receivedAt)` for the worker; raw `payload` kept |
| `vendors` | One doc per vendor, listings embedded | `waId` unique; `status` active / paused / removed; each listing has `description`, `priceMinKobo`, `priceMaxKobo`, `available`, `confirmedAt` (freshness) |
| `search_events` | Every buyer search | partial index on `createdAt` where `resultCount = 0`: these are the missed-demand log |

Indexes are declared in the schemas and built at boot (`autoIndex: true`), which is fine at pilot scale. When the collections grow, turn `autoIndex` off and build indexes as a release step.

**Vector search (not built).** Listing embeddings need a model choice first (it fixes the dimension). Two real options: MongoDB Atlas Vector Search (managed; check the free tier's limits and that your plan supports it), or, for a pilot of a few thousand listings, store the embedding array on each listing and rank candidates in the app after filtering by category and area. A self-hosted `mongod` does not provide Atlas Vector Search by default, so verify before choosing it. Also to add: `lead_links` (tracked redirects), `subscriptions`, `consents`.

## 6. WhatsApp setup (Meta Cloud API)

1. Create a Meta developer account and a Business portfolio, then an app of type Business with the WhatsApp product.
2. **Build phase:** use the free test number Meta creates. It can message at most 5 pre-verified recipient numbers (you, a co-dev, 2 vendors, 1 buyer).
3. **Pilot phase:** add a real business number (it must receive Meta's verification code by SMS or call and must not be registered in a normal WhatsApp app). Meta charges nothing for the number itself, only per-message fees. Test whether a Gramvoice virtual number receives the code before considering Twilio. Business verification and display-name approval take days, so start early.
4. Create a **system user** and generate a permanent access token with `whatsapp_business_messaging` and `whatsapp_business_management`. Do not use the 24-hour temporary token in production.
5. Set the webhook callback URL to `https://<your-domain>/webhooks/whatsapp`, use the same value as `WHATSAPP_VERIFY_TOKEN` for Meta's verify token, and subscribe to the `messages` field.
6. For local testing, use the ngrok setup in §8. The tunnel URL changes when ngrok restarts, so update Meta's callback URL each time unless you have a reserved ngrok domain.
7. Switch the app to Live mode (needs a privacy policy URL) so people outside the allowlist can message the number.

Twilio (only if Meta direct is impossible): billing is on top of Meta's fees; trial accounts are believed to be limited to the sandbox and need an upgrade to register a production sender. **Verify on Twilio's site before relying on this.**

### Messaging rules that shape the design

- A user's message opens a **24-hour window** in which free-form replies are allowed.
- Outside it, only **approved templates** may be sent (the weekly "still available?" ping).
- Replies to Nigerian users and templates are billed per Meta's rate card. Sources conflicted on exact rates, so **check Meta's official pricing page** before budgeting.

## 6b. AI providers

OpenAI and Groq are both reached through the OpenAI SDK (Groq via its OpenAI-compatible endpoint), so switching is configuration only. A common split is Groq for speech-to-text and OpenAI for photos. OpenAI enforces the output schema; Groq is asked for JSON with the schema in the prompt. In both cases the result is validated with zod and a malformed response is treated as a failure and retried. Not yet verified against either live API; test with real Pidgin sentences, voice notes and photos before the pilot.

## 7. Configuration

All variables are required (except `NODE_ENV`, `PORT`). The app exits at boot if any is missing or malformed.

| Variable | Notes |
|---|---|
| `MONGODB_URI` | `mongodb://` or `mongodb+srv://` URI including the database name |
| `WHATSAPP_VERIFY_TOKEN` | ≥16 chars, your own random value |
| `WHATSAPP_APP_SECRET` | ≥16 chars, from App settings > Basic |
| `WHATSAPP_ACCESS_TOKEN` | permanent system-user token |
| `WHATSAPP_PHONE_NUMBER_ID` | digits; events for other numbers are ignored |
| `WHATSAPP_GRAPH_API_VERSION` | e.g. `v23.0`; copy the current one from Meta's dashboard |
| `AI_TEXT_PROVIDER`, `AI_VISION_PROVIDER`, `AI_TRANSCRIBE_PROVIDER` | `openai` or `groq`, chosen per task (default `openai`) |
| `AI_TEXT_MODEL`, `AI_VISION_MODEL`, `AI_TRANSCRIBE_MODEL` | model ids on the chosen provider; the vision model must accept images. Check each provider's current model list |
| `OPENAI_API_KEY`, `GROQ_API_KEY` | a key is required only for providers that are selected |
| `PUBLIC_BASE_URL` | public https origin without trailing slash; used in tracked links |
| `WORKER_ENABLED` | `false` runs the webhook only |

Secrets come from the environment or a secret manager. `.env` is git-ignored.

## 8. Run locally

```bash
pnpm install
cp .env.example .env     # fill in
# MongoDB: Atlas free cluster, or a local mongod; put its URI in MONGODB_URI
pnpm start:dev
curl localhost:3000/health   # {"status":"ok"}
curl localhost:3000/ready    # {"status":"ok"} when MongoDB answers a ping
```

### Receive Meta webhooks locally

1. Install the ngrok CLI using [ngrok's official setup instructions](https://ngrok.com/download), then authenticate it with the token from your ngrok dashboard:

   ```bash
   ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>
   ```

   Keep this token private; do not put it in `.env` or commit it.
2. Start the app with `pnpm start:dev` and confirm MongoDB is ready at `http://localhost:3000/ready`.
3. In a second terminal run `pnpm tunnel`. Leave it running; copy the HTTPS forwarding URL it prints.
4. In Meta's App Dashboard, open WhatsApp > Configuration and set the callback URL to `<NGROK_HTTPS_URL>/webhooks/whatsapp`, the verify token to the exact `WHATSAPP_VERIFY_TOKEN` value from `.env`, and subscribe to `messages`.
5. Complete Meta's verification prompt. It calls the GET endpoint; subsequent signed POST deliveries are validated and saved to MongoDB's inbox.

The callback must use the current tunnel URL. If you change the app's port from 3000, run `ngrok http <PORT>` directly instead of `pnpm tunnel`. Stop the tunnel with Ctrl+C when finished.

Verify the handshake:
`curl "localhost:3000/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=123"` returns `123`.

The webhook stores inbound messages in MongoDB, and `InboxWorker` processes them in the background when `WORKER_ENABLED=true`. Automated replies require valid Meta Cloud API and AI provider credentials.

There are no SQL migrations. Schema changes are code changes; backfill existing documents with a one-off script when a field becomes required.

## 9. Security

Implemented:

- Webhook POST is rejected (401) without a valid HMAC-SHA256 signature over the **raw** body; comparison is constant-time. Verify token is also compared in constant time.
- Payload validated with zod (sender id format, size limits); malformed signed payloads get 400.
- Events addressed to a different phone number id are ignored.
- Idempotent ingest: duplicates cannot create documents (atomic upsert on a unique `wamid`).
- Mongo operators are only ever built from validated fields, never from raw request objects, so operator injection (`{"$ne": ...}`) is not possible.
- Config fails closed; no default secrets anywhere.
- Logs are JSON, contain counts and status codes only, never message text, phone numbers or tokens.
- Outbound client validates recipient and length, uses a 10 s timeout, never logs the token.

To do with the features that need them:

- Treat all message text and **photo/voice content as untrusted input to the LLM** (prompt injection): the model's output may only select an intent and fill typed fields, and never triggers actions directly. Validate its JSON with zod before use.
- External AI calls and media content must be validated end to end with real provider credentials and representative Uyo text, voice notes and photos.
- Admin page behind real authentication (`@nestjs/authentication`), never a shared password in code.
- Nigeria Data Protection Act: collect only what is needed (wa_id, optional name, listing details), record consent at first contact, provide a "delete my data" command, and keep retention short for raw payloads, voice notes and photos.
- Tracked-link redirects must only redirect to `wa.me` links built server-side from stored vendor ids, never to a user-supplied URL.

## 10. Roadmap and what is blocked

| Step | Status | Blocker |
|---|---|---|
| Scaffold, config, schema, signed webhook, inbox, health | Done | - |
| Meta app + number + token + webhook registration | **You** | Needs your Meta account and a number |
| Inbox worker (atomic claim, 3 attempts, stale-lock retry, failed state, per-sender limit) | Done, tested on real MongoDB | - |
| Vendor onboarding + search conversation | Built; AI calls **untested against the real OpenAI API** | `OPENAI_API_KEY` in `.env` |
| Voice notes (OpenAI transcription) | Built, untested; accuracy on Uyo Pidgin unknown | key + real voice notes |
| Photo search (vision model describes the photo, then text search) | Built, untested | key + real photos |
| Search | Built as MongoDB text search over LLM-extracted keywords (no embeddings) | upgrade to embeddings only if quality is poor |
| Lead tracking (`lead_links`, `/l/:token`) | Redirect endpoint exists; bot replies currently use direct `wa.me` links | Wire generated links into buyer replies before relying on lead counts |
| Freshness ("still available?" template) | Needs Meta template approval | approved template |
| Billing | Needs Paystack or Flutterwave account | account + keys |
| Admin page + missed-demand view | Buildable after auth | - |

**Decisions needed from you:** which LLM provider for intent and vision, which speech-to-text, which embedding model, and where it is hosted. Nothing above will be faked while these are open; the features stay absent until real providers are wired in.

Suggested LLM tests before choosing: 20 real Uyo photos, 20 Pidgin voice notes, 20 casual vendor registrations. Measure accuracy and cost per request, then pick.

## 11. Cost (pilot, estimates)

Model and Meta prices change and were not all verified; treat as order of magnitude.

- Hosting: one small VPS with MongoDB, or an existing server.
- Messages: keep one outbound message per search. The weekly template pings are the main cost driver if Meta bills them as marketing.
- Models: hosted API, small multimodal model. Measure real token use before budgeting.
- Roughly ₦10,000 to ₦60,000 per month for about 1,000 searches and 100 vendors was the earlier estimate; revisit after measuring.

## 12. Testing

- `pnpm test`: unit and controller tests (signature accept/reject, verify handshake, malformed payload, env fail-closed). Test doubles live only in `*.spec.ts`.
- `InboxService` is tested against a **real MongoDB** (`mongodb-memory-server`, downloads a `mongod` binary on first run): insert, duplicate delivery, 5 concurrent duplicates, wrong phone number id.
- Not yet tested: the Vendor and SearchEvent schemas (no code uses them yet) and the app booting against your real cluster. Check `/ready` once `MONGODB_URI` is set.
- Before pilot: send real WhatsApp messages end to end, replay the same delivery twice, and send a tampered body.

## 13. Operations

- `NODE_ENV=production`, `pnpm build`, `node dist/main.js`, behind HTTPS reverse proxy (Caddy or nginx). If proxied, set Express `trust proxy` so rate limits see client IPs.
- `GET /health` for liveness, `GET /ready` for readiness.
- Back up MongoDB daily (Atlas backups or `mongodump`); the vendor and listing data is the asset. Use a database user limited to this one database.
- Keep a pre-recorded demo and a web-chat fallback for the hackathon in case WhatsApp setup fails on the day.
