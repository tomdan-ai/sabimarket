import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

/** Verifies Meta's X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the app secret). */
@Injectable()
export class SignatureGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | undefined>; rawBody?: Buffer }>();
    const header = req.headers['x-hub-signature-256'];
    if (!header || !req.rawBody || !header.startsWith('sha256=')) {
      throw new UnauthorizedException();
    }
    const expected = createHmac('sha256', this.config.get('WHATSAPP_APP_SECRET', { infer: true }))
      .update(req.rawBody)
      .digest();
    const received = Buffer.from(header.slice('sha256='.length), 'hex');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new UnauthorizedException();
    }
    return true;
  }
}
