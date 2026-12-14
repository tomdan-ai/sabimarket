import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Env } from '../config/env.js';
import { InboundMessage } from '../whatsapp/inbound-message.schema.js';
import { ConversationService } from './conversation.service.js';

export const MAX_ATTEMPTS = 3;
/** A claimed message whose lock is older than this is assumed abandoned and is retried. */
export const LOCK_TIMEOUT_MS = 2 * 60_000;
const POLL_MS = 1500;
/** Delay before retrying a failed message, multiplied by the attempt number. */
const RETRY_DELAY_MS = 10_000;

@Injectable()
export class InboxWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(InboxWorker.name);
  private stopped = false;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly conversation: ConversationService,
    @InjectModel(InboundMessage.name) private readonly inbox: Model<InboundMessage>,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('WORKER_ENABLED', { infer: true })) {
      this.logger.log('Worker disabled');
      return;
    }
    this.loop = this.run();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    await this.loop;
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      let worked = false;
      try {
        worked = await this.tick();
      } catch (err) {
        this.logger.error('Worker tick failed', { error: err instanceof Error ? err.message : 'unknown' });
      }
      if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  /** Claims and processes one message. Returns false when the inbox is empty. */
  async tick(): Promise<boolean> {
    const msg = await this.claim();
    if (!msg) return false;

    if (msg.attempts > MAX_ATTEMPTS) {
      // Crashed repeatedly while processing: stop retrying.
      this.logger.error('Message abandoned after repeated crashes', { attempts: msg.attempts });
      await this.inbox.updateOne({ _id: msg._id }, { $set: { status: 'failed', processedAt: new Date(), lockedAt: null } });
      return true;
    }

    try {
      await this.conversation.handle(msg);
      await this.inbox.updateOne({ _id: msg._id }, { $set: { status: 'done', processedAt: new Date(), lockedAt: null } });
    } catch (err) {
      const error = err instanceof Error ? err.message : 'unknown';
      if (msg.attempts >= MAX_ATTEMPTS) {
        this.logger.error('Message failed permanently', { attempts: msg.attempts, error });
        await this.inbox.updateOne({ _id: msg._id }, { $set: { status: 'failed', processedAt: new Date(), lockedAt: null } });
        await this.conversation.sendFallback(msg.waId).catch(() => undefined);
      } else {
        // Stay 'processing' with a back-dated lock so it becomes claimable again after RETRY_DELAY_MS * attempts.
        this.logger.warn('Message failed, will retry', { attempts: msg.attempts, error });
        const lockedAt = new Date(Date.now() - LOCK_TIMEOUT_MS + RETRY_DELAY_MS * msg.attempts);
        await this.inbox.updateOne({ _id: msg._id }, { $set: { lockedAt } });
      }
    }
    return true;
  }

  /** Atomically takes the oldest unprocessed (or abandoned) message so two workers never share one. */
  private claim() {
    const staleBefore = new Date(Date.now() - LOCK_TIMEOUT_MS);
    return this.inbox.findOneAndUpdate(
      {
        $or: [
          { status: 'received' },
          { status: 'processing', lockedAt: { $lt: staleBefore } },
        ],
      },
      { $set: { status: 'processing', lockedAt: new Date() }, $inc: { attempts: 1 } },
      { sort: { receivedAt: 1 }, returnDocument: 'after' },
    );
  }
}
