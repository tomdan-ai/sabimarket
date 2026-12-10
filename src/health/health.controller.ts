import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { SkipThrottle } from '@nestjs/throttler';
import type { Connection } from 'mongoose';

@Controller()
@SkipThrottle()
export class HealthController {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  /** Liveness: the process is up. Never touches the database. */
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  /** Readiness: the database answers a ping. */
  @Get('ready')
  async ready() {
    try {
      await this.connection.db?.admin().ping();
    } catch {
      throw new ServiceUnavailableException();
    }
    if (!this.connection.db) throw new ServiceUnavailableException();
    return { status: 'ok' };
  }
}
