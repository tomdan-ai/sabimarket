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

For production deployment, follow [docs/RENDER.md](docs/RENDER.md). SabiMarket runs as a Render Web Service (not a Static Site) so the same process can serve the page, receive WhatsApp webhooks, and process the inbox.

## Status

Implemented: config validation, MongoDB schemas (Mongoose), signed WhatsApp webhook (verify handshake, HMAC signature check, deduplicated inbox), inbox worker with retries, vendor registration and text search, AI text/voice/photo processing, outbound WhatsApp client, health endpoints, and landing page.

Needs real credentials and end-to-end validation: Meta Cloud API setup, MongoDB connection, and AI provider/model configuration. Billing and an admin/missed-demand dashboard are not implemented. See [docs/TECHNICAL.md](docs/TECHNICAL.md) for status and [docs/RENDER.md](docs/RENDER.md) for deployment steps.
