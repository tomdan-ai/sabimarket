import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument, Types } from 'mongoose';

/** One document per vendor. Listings are embedded: a vendor owns them and they are always read together. */
@Schema({ _id: true })
export class Listing {
  @Prop({ type: String, required: true, maxlength: 1000 })
  description: string;

  /** Normalised English search terms extracted at registration. */
  @Prop({ type: [String], default: [] })
  keywords: string[];

  /** Integer kobo, never floats. */
  @Prop({ type: Number, min: 0, validate: Number.isSafeInteger })
  priceMinKobo?: number;

  @Prop({ type: Number, min: 0, validate: Number.isSafeInteger })
  priceMaxKobo?: number;

  @Prop({ type: Boolean, default: true })
  available: boolean;

  /** Freshness: last time the vendor confirmed it is still available. */
  @Prop({ type: Date, default: () => new Date() })
  confirmedAt: Date;

  /** The inbound message that created this listing; makes registration retry-safe. */
  @Prop({ type: String, required: true })
  sourceWamid: string;

  /** WhatsApp media ID for a product photo, if the vendor sent one. */
  @Prop({ type: String })
  imageMediaId?: string;
}
export const ListingSchema = SchemaFactory.createForClass(Listing);

@Schema({ collection: 'vendors', timestamps: true, versionKey: false })
export class Vendor {
  @Prop({ type: String, required: true, unique: true })
  waId: string;

  @Prop({ type: String })
  name?: string;

  @Prop({ type: String })
  category?: string;

  @Prop({ type: String })
  area?: string;

  @Prop({ type: String, enum: ['active', 'paused', 'removed'], default: 'active' })
  status: 'active' | 'paused' | 'removed';

  @Prop({ type: [ListingSchema], default: [] })
  listings: Listing[];
}
export type VendorDocument = HydratedDocument<Vendor>;
export const VendorSchema = SchemaFactory.createForClass(Vendor);
VendorSchema.index({ status: 1, area: 1 });
VendorSchema.index(
  { category: 'text', 'listings.description': 'text', 'listings.keywords': 'text' },
  { name: 'vendor_text', weights: { 'listings.keywords': 10, category: 5, 'listings.description': 2 } },
);

/** Every buyer search, including empty ones: the missed-demand log. */
@Schema({ collection: 'search_events', versionKey: false })
export class SearchEvent {
  /** Source message; one event per message even if the message is retried. */
  @Prop({ type: String, required: true, unique: true })
  wamid: string;

  @Prop({ type: String, required: true })
  buyerWaId: string;

  @Prop({ type: String, required: true })
  queryText: string;

  @Prop({ type: Number, required: true, min: 0 })
  resultCount: number;

  @Prop({ type: Date, default: () => new Date() })
  createdAt: Date;
}
export type SearchEventDocument = HydratedDocument<SearchEvent>;
export const SearchEventSchema = SchemaFactory.createForClass(SearchEvent);
SearchEventSchema.index({ createdAt: 1 }, { partialFilterExpression: { resultCount: 0 } });
SearchEventSchema.index({ buyerWaId: 1 });

/** Who has messaged us, and whether they have been shown the data notice. */
@Schema({ collection: 'contacts', versionKey: false })
export class Contact {
  @Prop({ type: String, required: true, unique: true })
  waId: string;

  @Prop({ type: Date, default: () => new Date() })
  firstSeenAt: Date;

  @Prop({ type: Date, default: null })
  noticeSentAt: Date | null;
}
export type ContactDocument = HydratedDocument<Contact>;
export const ContactSchema = SchemaFactory.createForClass(Contact);

/** Tracked redirect to a vendor's WhatsApp chat; clicks are the lead count. */
@Schema({ collection: 'lead_links', versionKey: false })
export class LeadLink {
  @Prop({ type: String, required: true, unique: true })
  token: string;

  @Prop({ type: Object, required: true })
  vendorId: Types.ObjectId;

  @Prop({ type: String, required: true })
  buyerWaId: string;

  @Prop({ type: Number, default: 0 })
  clicks: number;

  @Prop({ type: Date, default: () => new Date() })
  createdAt: Date;
}
export type LeadLinkDocument = HydratedDocument<LeadLink>;
export const LeadLinkSchema = SchemaFactory.createForClass(LeadLink);
LeadLinkSchema.index({ vendorId: 1 });
LeadLinkSchema.index({ buyerWaId: 1 });
