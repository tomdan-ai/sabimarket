# Deploy SabiMarket on Render

SabiMarket needs one always-running **Web Service**. That one Node process serves
the landing page, receives WhatsApp webhooks, and runs the inbox worker. Do not
deploy it as a Render Static Site: a static site cannot run the NestJS webhook
or worker.

The app stores messages and vendor listings in MongoDB. Use MongoDB Atlas (or
another reachable MongoDB service); Render's local filesystem is not the
database.

## 1. Prepare MongoDB

1. Create a MongoDB Atlas cluster and a database user with access to the
   SabiMarket database.
2. In Atlas Network Access, allow connections from your Render service. Prefer
   the service's outbound IP addresses when your Render plan provides them.
3. Copy the application connection string, including a database name, for
   example `mongodb+srv://.../sabimarket`. URL-encode special characters in the
   username or password.

Keep the database password private. Do not commit the URI or paste it into chat.

## 2. Create the Render service

In the Render Dashboard, choose **New → Web Service**, connect this repository,
and select the branch to deploy. Use the repository root as the Root Directory
and these settings:

| Setting | Value |
|---|---|
| Language | Node |
| Build command | `pnpm install --frozen-lockfile && pnpm build` |
| Start command | `pnpm start:prod` |
| Health check path | `/ready` |
| Instance | An always-on paid instance for a production bot |

Render provides `PORT`; do not set it to a fixed value. The app listens on that
port. `/ready` checks MongoDB, so a deploy is not marked healthy until the
database answers. `/health` is a liveness check and does not check the database.

Render's Free web services spin down after 15 minutes without traffic and can
take about a minute to start again. That is fine for a preview, but a sleeping
webhook may be slow to answer Meta. Use an always-on instance for reliable
production message handling. See [Render's free-instance limitations](https://render.com/docs/free#spinning-down-on-idle).

## 3. Add environment variables

Add these in the service's **Environment** settings. Never commit production
secrets in `.env`, `render.yaml`, or source code.

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Atlas connection string from step 1 |
| `WHATSAPP_VERIFY_TOKEN` | A random secret you create, at least 16 characters |
| `WHATSAPP_APP_SECRET` | **App Secret** from Meta App Dashboard → App settings → Basic |
| `WHATSAPP_ACCESS_TOKEN` | A long-lived system-user access token with WhatsApp messaging permission; don't use the temporary setup token in production |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta's numeric **Phone number ID**; this is not the public phone number |
| `WHATSAPP_GRAPH_API_VERSION` | The Graph API version shown by Meta for your app, such as `v23.0` |
| `AI_TEXT_PROVIDER` | `openai` |
| `AI_VISION_PROVIDER` | `openai` |
| `AI_TRANSCRIBE_PROVIDER` | `openai` |
| `AI_TEXT_MODEL` | An available text model ID for your provider |
| `AI_VISION_MODEL` | An available model ID that accepts image input |
| `AI_TRANSCRIBE_MODEL` | An available transcription model ID |
| `OPENAI_API_KEY` | API key for the selected OpenAI tasks |
| `PUBLIC_BASE_URL` | The service's public HTTPS origin, with no trailing slash, e.g. `https://sabimarket.onrender.com` |
| `WORKER_ENABLED` | `true` |

Generate a verify token locally, for example with `openssl rand -hex 32`, then
put that same value in Render and Meta. Do not send it to anyone or use it as
the App Secret.

The Render URL is assigned to the service when it is created. Set
`PUBLIC_BASE_URL` to that exact origin. The application currently requires this
setting at startup, although the current conversation replies do not yet use it
to build their vendor links.

`WHATSAPP_API_BASE_URL` is only for local simulation; leave it unset in
production. If you choose Groq for any AI task instead, set that task's provider
to `groq` and add `GROQ_API_KEY`. The app validates all required settings at
startup and exits if one is missing or malformed.

The website's WhatsApp buttons point to **+234 706 971 5333**. Make sure that
this is the actual WhatsApp Cloud API business number connected to the Meta
phone-number ID and access token above. The public number and Meta's phone
number ID are different values.

## 4. Deploy and check the service

Save the environment settings and deploy. After the deploy is healthy, check:

- `https://<your-service>.onrender.com/` — SabiMarket landing page
- `https://<your-service>.onrender.com/health` — `{"status":"ok"}`
- `https://<your-service>.onrender.com/ready` — `{"status":"ok"}` when MongoDB is reachable

If `/ready` fails, check the Render logs and Atlas Network Access, database
credentials, and `MONGODB_URI`. The app's production config intentionally
refuses to start with missing required variables.

## 5. Connect Meta's WhatsApp webhook

In the Meta App Dashboard:

1. Add/configure WhatsApp. For an initial test, Meta's test number can be used
   with a recipient number added to its allowed list. For production, connect
   the Cloud API business phone number that corresponds to
   `WHATSAPP_PHONE_NUMBER_ID`.
2. Open **WhatsApp → Configuration → Webhook**.
3. Set the **Callback URL** to
   `https://<your-service>.onrender.com/webhooks/whatsapp`.
4. Set the **Verify token** to exactly the same value as Render's
   `WHATSAPP_VERIFY_TOKEN`. This is a secret you create; it is **not** the App
   Secret or access token.
5. Click **Verify and save**, then subscribe the webhook to the `messages`
   field.
6. For live users, finish Meta's required business/app setup and use an
   approved, long-lived system-user token. Meta's temporary test token expires.

The callback must use HTTPS and the exact `/webhooks/whatsapp` path. This app
does not use a global `/api` prefix.

### What the webhook does

- Meta first calls **GET** with `hub.mode`, `hub.verify_token`, and
  `hub.challenge`. SabiMarket compares the verify token and returns the
  challenge as the response body.
- For each **POST**, SabiMarket checks Meta's `X-Hub-Signature-256` HMAC using
  `WHATSAPP_APP_SECRET` and the unmodified request body. `rawBody` is enabled
  in `src/main.ts` for this check.
- A valid message is stored in MongoDB before the app acknowledges the POST.
  The unique WhatsApp message ID makes a repeated delivery safe.
- The webhook does **not** wait for AI processing. The inbox worker claims the
  stored message, then classifies it, searches or registers a listing, and
  sends a WhatsApp reply. Keep `WORKER_ENABLED=true` or messages will remain
  unprocessed.
- If MongoDB cannot store the message, the endpoint fails instead of returning
  a success response; Meta can retry the delivery.

Use the **App Secret** for the POST signature and the separately generated
**Verify token** for the GET challenge. Confusing the two is a common reason
verification or signature checks fail.

## 6. Send a test message

Use a recipient allowed by Meta's WhatsApp test-number setup, or a real
WhatsApp user once the business number is live. Send a simple buyer query and
then a vendor listing. Watch the Render service logs:

- `Inbound messages stored` confirms the webhook accepted a new message.
- The inbox worker should process it and send a reply.
- A duplicate delivery may report zero newly stored messages; that is expected.

The text, photo, and voice-note AI flows are implemented, but verify them with
real provider credentials and sample messages before relying on them. Check the
Render logs for provider or WhatsApp Graph API errors; the app logs outbound
HTTP status codes without logging access tokens.

## Webhook troubleshooting

| Symptom | Check |
|---|---|
| Meta cannot verify callback | URL is exactly `/webhooks/whatsapp`; service is healthy; Render and Meta have the same `WHATSAPP_VERIFY_TOKEN`; token is at least 16 characters |
| POST returns `401` | `WHATSAPP_APP_SECRET` is the App Secret for the sending Meta app; do not use the access token or verify token |
| POST returns `400` | Check Meta's webhook payload and confirm the subscribed field is `messages` |
| POST returns `5xx` | Check Render logs, MongoDB availability, and Atlas network access; Meta should retry a failed delivery |
| POST returns `200`, but there is no reply | `WORKER_ENABLED=true`; AI provider/model/key are valid; check worker and outbound Graph API errors in Render logs |
| Reply works but a buyer cannot open the bot | The landing page's public number is registered as the same Cloud API business sender, and the number is in international format |
| Buyer gets an empty search | Register some vendor listings first; search only matches active listings already in MongoDB |

## Current backend limitations

- AI calls and media handling still need end-to-end validation with real provider
  keys, a Meta business number, voice notes, and photos.
- Search uses MongoDB text search, not vector search.
- Bot replies currently link directly to vendors' `wa.me` numbers. The `/l/:token`
  redirect endpoint exists, but those conversation links do not yet use it, so
  do not rely on vendor lead-click counts yet.
- Billing and an admin/missed-demand dashboard are not implemented.
