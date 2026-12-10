import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { InboundMessage, InboundMessageSchema } from './inbound-message.schema.js';
import { InboxService } from './inbox.service.js';
import { SignatureGuard } from './signature.guard.js';
import { WhatsappClient } from './whatsapp-client.service.js';
import { WhatsappController } from './whatsapp.controller.js';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: InboundMessage.name, schema: InboundMessageSchema }]),
  ],
  controllers: [WhatsappController],
  providers: [InboxService, SignatureGuard, WhatsappClient],
  exports: [InboxService, WhatsappClient],
})
export class WhatsappModule {}
