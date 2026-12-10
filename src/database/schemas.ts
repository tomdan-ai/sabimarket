import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

/** One document per vendor. Listings are embedded: a vendor owns them and they are always read with it. */
@Schema({ _id: true })
export class Listing {
  @Prop({ type: String, required: true, maxlength: 1000 })
  description: string;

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
VendorSchema.index({ status: 1, category: 1, area: 1 });

/** Every buyer search, including empty ones: the missed-demand log. */
@Schema({ collection: 'search_events', versionKey: false })
export class SearchEvent {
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
// Missed-demand queries only touch empty searches.
SearchEventSchema.index({ createdAt: 1 }, { partialFilterExpression: { resultCount: 0 } });
