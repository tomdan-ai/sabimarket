import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InboundMessage } from './inbound-message.entity.js';
import { InboxService } from './inbox.service.js';
import { SignatureGuard } from './signature.guard.js';
import { WhatsappClient } from './whatsapp-client.service.js';
import { WhatsappController } from './whatsapp.controller.js';

@Module({
  imports: [TypeOrmModule.forFeature([InboundMessage])],
  controllers: [WhatsappController],
  providers: [InboxService, SignatureGuard, WhatsappClient],
  exports: [InboxService, WhatsappClient],
})
export class WhatsappModule {}
