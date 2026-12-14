import { ConfigService } from '@nestjs/config';
import { AiService } from './ai.service.js';
import { envSchema } from '../config/env.js';

const base = {
  MONGODB_URI: 'mongodb://h/db', WHATSAPP_VERIFY_TOKEN: 'v'.repeat(16), WHATSAPP_APP_SECRET: 's'.repeat(16),
  WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_GRAPH_API_VERSION: 'v25.0',
  AI_TEXT_MODEL: 'm', AI_VISION_MODEL: 'm', AI_TRANSCRIBE_MODEL: 'm', PUBLIC_BASE_URL: 'https://x.test',
};

describe('AI provider config', () => {
  it('requires a key for every selected provider', () => {
    expect(envSchema.safeParse(base).success).toBe(false);
    expect(envSchema.safeParse({ ...base, OPENAI_API_KEY: 'k'.repeat(20) }).success).toBe(true);
  });

  it('needs only the Groq key when everything is routed to Groq', () => {
    const groq = { ...base, AI_TEXT_PROVIDER: 'groq', AI_VISION_PROVIDER: 'groq', AI_TRANSCRIBE_PROVIDER: 'groq' };
    expect(envSchema.safeParse(groq).success).toBe(false);
    expect(envSchema.safeParse({ ...groq, GROQ_API_KEY: 'g'.repeat(20) }).success).toBe(true);
  });

  it('allows mixing providers per task but then needs both keys', () => {
    const mixed = { ...base, AI_TRANSCRIBE_PROVIDER: 'groq', OPENAI_API_KEY: 'k'.repeat(20) };
    expect(envSchema.safeParse(mixed).success).toBe(false);
    expect(envSchema.safeParse({ ...mixed, GROQ_API_KEY: 'g'.repeat(20) }).success).toBe(true);
  });

  it('refuses to call a provider with no key', async () => {
    const cfg = new ConfigService({ ...base, AI_TEXT_PROVIDER: 'groq' });
    await expect(new AiService(cfg as never).classify('hi')).rejects.toThrow('No API key');
  });
});
