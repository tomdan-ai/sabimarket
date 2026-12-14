import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { envSchema } from '../config/env.js';
import { InboxService } from './inbox.service.js';
import { SignatureGuard } from './signature.guard.js';
import { WhatsappController } from './whatsapp.controller.js';

const env = {
  MONGODB_URI: 'mongodb://localhost:27017/test',
  WHATSAPP_VERIFY_TOKEN: 'verify-token-1234567890',
  WHATSAPP_APP_SECRET: 'app-secret-1234567890',
  WHATSAPP_ACCESS_TOKEN: 'token',
  WHATSAPP_PHONE_NUMBER_ID: '1234567890',
  WHATSAPP_GRAPH_API_VERSION: 'v23.0',
  OPENAI_API_KEY: 'test-key-0123456789abcdef',
  AI_TEXT_MODEL: 'test-model',
  AI_VISION_MODEL: 'test-model',
  AI_TRANSCRIBE_MODEL: 'test-stt',
  PUBLIC_BASE_URL: 'https://example.test',
};

const sign = (body: string, secret = env.WHATSAPP_APP_SECRET) =>
  'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

const payload = JSON.stringify({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'waba',
      changes: [
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: env.WHATSAPP_PHONE_NUMBER_ID },
            contacts: [{ wa_id: '2348012345678', profile: { name: 'Ada' } }],
            messages: [
              { id: 'wamid.1', from: '2348012345678', type: 'text', text: { body: 'wig 7k' } },
            ],
          },
        },
      ],
    },
  ],
});

describe('WhatsappController', () => {
  let app: INestApplication;
  const ingest = vi.fn().mockResolvedValue(1);

  beforeEach(async () => {
    ingest.mockClear();
    const mod = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => envSchema.parse(env)],
        }),
      ],
      controllers: [WhatsappController],
      providers: [SignatureGuard, { provide: InboxService, useValue: { ingest } }],
    }).compile();
    app = mod.createNestApplication({ rawBody: true });
    await app.init();
  });

  afterEach(() => app.close());

  it('echoes the challenge when the verify token matches', () =>
    request(app.getHttpServer())
      .get('/webhooks/whatsapp')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': env.WHATSAPP_VERIFY_TOKEN, 'hub.challenge': '4242' })
      .expect(200)
      .expect('4242'));

  it('rejects a wrong verify token', () =>
    request(app.getHttpServer())
      .get('/webhooks/whatsapp')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '4242' })
      .expect(403));

  it('rejects an unsigned delivery', async () => {
    await request(app.getHttpServer())
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('rejects a delivery signed with the wrong secret', async () => {
    await request(app.getHttpServer())
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(payload, 'another-secret-1234567'))
      .send(payload)
      .expect(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('accepts a correctly signed delivery and stores it', async () => {
    await request(app.getHttpServer())
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(payload))
      .send(payload)
      .expect(200)
      .expect({ stored: 1 });
    expect(ingest).toHaveBeenCalledOnce();
  });

  it('rejects a signed but malformed payload', async () => {
    const bad = JSON.stringify({ object: 'other' });
    await request(app.getHttpServer())
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(bad))
      .send(bad)
      .expect(400);
  });
});
