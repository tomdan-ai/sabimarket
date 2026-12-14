import { envSchema } from './env.js';

describe('envSchema', () => {
  it('fails closed when WhatsApp secrets are missing', () => {
    expect(envSchema.safeParse({ MONGODB_URI: 'mongodb://h/db' }).success).toBe(false);
  });

  it('only allows a WhatsApp API base-url override outside production', () => {
    const base = {
      MONGODB_URI: 'mongodb://h/db', WHATSAPP_VERIFY_TOKEN: 'v'.repeat(16), WHATSAPP_APP_SECRET: 's'.repeat(16),
      WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_GRAPH_API_VERSION: 'v25.0',
      AI_TEXT_MODEL: 'm', AI_VISION_MODEL: 'm', AI_TRANSCRIBE_MODEL: 'm', PUBLIC_BASE_URL: 'https://x.test',
      OPENAI_API_KEY: 'k'.repeat(20),
    };
    const local = { ...base, WHATSAPP_API_BASE_URL: 'http://localhost:4010' };
    expect(envSchema.safeParse({ ...local, NODE_ENV: 'development' }).success).toBe(true);
    expect(envSchema.safeParse({ ...local, NODE_ENV: 'production' }).success).toBe(false);
    expect(envSchema.safeParse({ ...base, NODE_ENV: 'development', WHATSAPP_API_BASE_URL: 'http://evil.test' }).success).toBe(false);
  });
});
