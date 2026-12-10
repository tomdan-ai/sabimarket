import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import type { Env } from '../config/env.js';
import { InboxService } from './inbox.service.js';
import { SignatureGuard } from './signature.guard.js';
import { webhookSchema } from './webhook.schema.js';

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

@Controller('webhooks/whatsapp')
@SkipThrottle()
export class WhatsappController {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly inbox: InboxService,
  ) {}

  /** Meta's one-time subscription handshake. */
  @Get()
  verify(@Query() query: Record<string, unknown>): string {
    const mode = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (
      mode !== 'subscribe' ||
      typeof token !== 'string' ||
      typeof challenge !== 'string' ||
      !safeEqual(token, this.config.get('WHATSAPP_VERIFY_TOKEN', { infer: true }))
    ) {
      throw new ForbiddenException();
    }
    return challenge;
  }

  /** Signed event delivery. Persists, then acknowledges; no processing happens in-request. */
  @Post()
  @HttpCode(200)
  @UseGuards(SignatureGuard)
  async receive(@Req() req: { body: unknown }): Promise<{ stored: number }> {
    const parsed = webhookSchema.safeParse(req.body);
    if (!parsed.success) throw new BadRequestException();
    const stored = await this.inbox.ingest(
      parsed.data,
      this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true }),
    );
    return { stored };
  }
}
