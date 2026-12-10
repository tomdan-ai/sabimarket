import { envSchema } from './env.js';

describe('envSchema', () => {
  it('fails closed when WhatsApp secrets are missing', () => {
    expect(envSchema.safeParse({ DATABASE_URL: 'postgres://u:p@h/db' }).success).toBe(false);
  });
});
