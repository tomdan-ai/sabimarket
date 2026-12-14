import { z } from 'zod';

const providerSchema = z.enum(['openai', 'groq']).default('openai');

export const envSchema = z
  .object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//),
  WHATSAPP_VERIFY_TOKEN: z.string().min(16),
  WHATSAPP_APP_SECRET: z.string().min(16),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1),
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d+$/),
  WHATSAPP_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/),
  /** Override of https://graph.facebook.com for local simulation only; rejected in production. */
  WHATSAPP_API_BASE_URL: z.string().url().optional(),
  /** Each AI task can use a different provider (e.g. Groq for speech, OpenAI for photos). */
  AI_TEXT_PROVIDER: providerSchema,
  AI_VISION_PROVIDER: providerSchema,
  AI_TRANSCRIBE_PROVIDER: providerSchema,
  AI_TEXT_MODEL: z.string().min(1),
  /** Must be a vision-capable model on the chosen provider. */
  AI_VISION_MODEL: z.string().min(1),
  AI_TRANSCRIBE_MODEL: z.string().min(1),
  OPENAI_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  /** Public https origin of this app; used to build tracked links sent to buyers. */
  PUBLIC_BASE_URL: z.string().url().refine((u) => u.startsWith('https://') && !u.endsWith('/')),
  WORKER_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  })
  .superRefine((env, ctx) => {
    if (env.WHATSAPP_API_BASE_URL) {
      const u = new URL(env.WHATSAPP_API_BASE_URL);
      const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
      if (env.NODE_ENV === 'production' || (u.protocol !== 'https:' && !local)) {
        ctx.addIssue({
          code: 'custom',
          path: ['WHATSAPP_API_BASE_URL'],
          message: 'WHATSAPP_API_BASE_URL is only allowed outside production, and must be https unless it is localhost',
        });
      }
    }
    const used = new Set([env.AI_TEXT_PROVIDER, env.AI_VISION_PROVIDER, env.AI_TRANSCRIBE_PROVIDER]);
    for (const [provider, key] of [['openai', 'OPENAI_API_KEY'], ['groq', 'GROQ_API_KEY']] as const) {
      if (used.has(provider) && (env[key] ?? '').length < 20) {
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required because ${provider} is selected` });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;
