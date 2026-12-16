# SabiMarket

WhatsApp vendor-discovery bot for Uyo. Vendors register by chatting (text or voice note, no login). Buyers search by text, voice or photo and get the top matching vendors back. Vendors pay a subscription to be listed.

Full design, setup and roadmap: **[docs/TECHNICAL.md](docs/TECHNICAL.md)**.

## Quick start

```bash
pnpm install
cp .env.example .env        # fill in every value; the app refuses to boot otherwise
pnpm start:dev
```

For local Meta webhook testing, install and authenticate the ngrok CLI, then run
`pnpm tunnel` in a second terminal. In Meta's WhatsApp webhook configuration,
use the ngrok HTTPS URL with `/webhooks/whatsapp` appended. See
[docs/TECHNICAL.md](docs/TECHNICAL.md#8-run-locally) for the full setup.

Checks: `pnpm test`, `pnpm lint`, `pnpm build`. Liveness `GET /health`, readiness `GET /ready`.

The root route serves the SabiMarket landing page. Its WhatsApp links, chat illustrations and motion script are in `public/`; update the links in `public/index.html` if the bot number changes.

## Status

Built and tested: config validation, MongoDB schemas (Mongoose), signed WhatsApp webhook (verify handshake, HMAC signature check, dedupe by message id, durable inbox), outbound text client, health endpoints.
Not built yet (needs decisions/keys, see docs §10): inbox worker, speech-to-text, LLM intent/vision, search ranking, vendor onboarding flow, lead tracking, billing.
