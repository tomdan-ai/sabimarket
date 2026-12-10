import { envSchema } from './env.js';

describe('envSchema', () => {
  it('fails closed when WhatsApp secrets are missing', () => {
    expect(envSchema.safeParse({ MONGODB_URI: 'mongodb://h/db' }).success).toBe(false);
  });
});
