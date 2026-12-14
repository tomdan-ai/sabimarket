import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiModule } from '../ai/ai.module.js';
import {
  Contact,
  ContactSchema,
  LeadLink,
  LeadLinkSchema,
  SearchEvent,
  SearchEventSchema,
  Vendor,
  VendorSchema,
} from '../database/schemas.js';
import { InboundMessage, InboundMessageSchema } from '../whatsapp/inbound-message.schema.js';
import { WhatsappModule } from '../whatsapp/whatsapp.module.js';
import { ConversationService } from './conversation.service.js';
import { InboxWorker } from './inbox-worker.service.js';
import { LeadsController } from './leads.controller.js';
import { VendorsService } from './vendors.service.js';

@Module({
  imports: [
    AiModule,
    WhatsappModule,
    MongooseModule.forFeature([
      { name: Vendor.name, schema: VendorSchema },
      { name: SearchEvent.name, schema: SearchEventSchema },
      { name: Contact.name, schema: ContactSchema },
      { name: LeadLink.name, schema: LeadLinkSchema },
      { name: InboundMessage.name, schema: InboundMessageSchema },
    ]),
  ],
  controllers: [LeadsController],
  providers: [VendorsService, ConversationService, InboxWorker],
})
export class BotModule {}
