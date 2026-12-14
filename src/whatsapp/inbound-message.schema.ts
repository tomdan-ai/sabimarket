import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

export const INBOUND_STATUSES = ['received', 'processing', 'done', 'failed'] as const;
export type InboundStatus = (typeof INBOUND_STATUSES)[number];

/** Inbox: every WhatsApp message is stored once, keyed by its wamid. */
@Schema({ collection: 'inbound_messages', versionKey: false })
export class InboundMessage {
  @Prop({ type: String, required: true, unique: true })
  wamid: string;

  @Prop({ type: String, required: true })
  waId: string;

  @Prop({ type: String, default: null })
  profileName: string | null;

  @Prop({ type: String, required: true })
  type: string;

  @Prop({ type: String, default: null })
  body: string | null;

  /** Raw message object as delivered by Meta. */
  @Prop({ type: Object, required: true })
  payload: Record<string, unknown>;

  @Prop({ type: String, enum: INBOUND_STATUSES, default: 'received' })
  status: InboundStatus;

  @Prop({ type: Number, default: 0 })
  attempts: number;

  /** Set when a worker claims the message; a stale lock means the worker died. */
  @Prop({ type: Date, default: null })
  lockedAt: Date | null;

  @Prop({ type: Date, default: () => new Date() })
  receivedAt: Date;

  @Prop({ type: Date, default: null })
  processedAt: Date | null;
}

export type InboundMessageDocument = HydratedDocument<InboundMessage>;
export const InboundMessageSchema = SchemaFactory.createForClass(InboundMessage);
// Worker claims the oldest 'received' message.
InboundMessageSchema.index({ status: 1, receivedAt: 1 });
