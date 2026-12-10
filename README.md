# SabiMarket

WhatsApp vendor-discovery bot for Uyo. Vendors register by chatting (text or voice note, no login). Buyers search by text, voice or photo and get the top matching vendors back. Vendors pay a subscription to be listed.

Full design, setup and roadmap: **[docs/TECHNICAL.md](docs/TECHNICAL.md)**.

## Quick start

```bash
pnpm install
cp .env.example .env        # fill in every value; the app refuses to boot otherwise
pnpm build && pnpm db:migrate
pnpm start:dev
```

Checks: `pnpm test`, `pnpm lint`, `pnpm build`. Liveness `GET /health`, readiness `GET /ready`.

## Status

Built and tested: config validation, Postgres schema + migration, signed WhatsApp webhook (verify handshake, HMAC signature check, dedupe by message id, durable inbox), outbound text client, health endpoints.
Not built yet (needs decisions/keys, see docs §10): inbox worker, speech-to-text, LLM intent/vision, search ranking, vendor onboarding flow, lead tracking, billing.
