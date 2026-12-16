import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Intent } from '../ai/ai.schemas.js';
import {
  LeadLink,
  Listing,
  SearchEvent,
  Vendor,
  type VendorDocument,
} from '../database/schemas.js';

export interface SearchHit {
  vendorName: string;
  waId: string;
  area: string | null;
  description: string;
  priceMinKobo: number | null;
  priceMaxKobo: number | null;
  imageMediaId: string | null;
  link: string;
}

const MAX_LISTINGS_PER_VENDOR = 50;
const RESULTS = 3;

/** Strips control characters and caps length for vendor-supplied text that is echoed to buyers. */
export function clean(text: string | null | undefined, max: number): string {
  return (text ?? '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

@Injectable()
export class VendorsService {
  constructor(
    @InjectModel(Vendor.name) private readonly vendors: Model<Vendor>,
    @InjectModel(SearchEvent.name) private readonly searchEvents: Model<SearchEvent>,
    @InjectModel(LeadLink.name) private readonly leads: Model<LeadLink>,
  ) {}

  /** Registers (or adds a listing for) a vendor. Safe to retry: a listing is keyed by its source wamid. */
  async register(
    waId: string,
    profileName: string | null,
    intent: Intent,
    wamid: string,
    imageMediaId?: string | null,
  ): Promise<void> {
    const set: Record<string, string> = {};
    const explicitName = clean(intent.vendorName, 80);
    const fallbackName = clean(profileName, 80);
    if (explicitName) set.name = explicitName;
    if (intent.area) set.area = clean(intent.area, 80);
    if (intent.category) set.category = clean(intent.category, 60);

    await this.vendors.updateOne(
      { waId },
      {
        $setOnInsert: { waId, status: 'active', listings: [], ...(!explicitName && fallbackName ? { name: fallbackName } : {}) },
        ...(Object.keys(set).length ? { $set: set } : {}),
      },
      { upsert: true },
    );

    const listing: Partial<Listing> = {
      description: clean(intent.itemDescription, 500),
      keywords: intent.keywords.map((k) => clean(k, 40).toLowerCase()).filter(Boolean),
      available: true,
      confirmedAt: new Date(),
      sourceWamid: wamid,
    };
    if (intent.priceMinNaira !== null) listing.priceMinKobo = intent.priceMinNaira * 100;
    if (intent.priceMaxNaira !== null) listing.priceMaxKobo = intent.priceMaxNaira * 100;
    else if (intent.priceMinNaira !== null) listing.priceMaxKobo = intent.priceMinNaira * 100;
    if (imageMediaId) listing.imageMediaId = imageMediaId;

    await this.vendors.updateOne(
      {
        waId,
        status: 'active',
        'listings.sourceWamid': { $ne: wamid },
        [`listings.${MAX_LISTINGS_PER_VENDOR - 1}`]: { $exists: false },
      },
      { $push: { listings: listing } },
    );
  }

  /** Text search over vendors. Returns up to 3 hits with tracked links, and logs the search (also when empty). */
  async search(buyerWaId: string, intent: Intent, queryText: string, wamid: string): Promise<SearchHit[]> {
    const terms = [...new Set([...intent.keywords, ...(intent.itemDescription ? [intent.itemDescription] : [])])]
      .map((t) => clean(t, 60).toLowerCase())
      .filter(Boolean);

    let hits: SearchHit[] = [];
    if (terms.length > 0) {
      const candidates = await this.vendors
        .find(
          { status: 'active', waId: { $ne: buyerWaId }, $text: { $search: terms.join(' ') } },
          { score: { $meta: 'textScore' } },
        )
        .sort({ score: { $meta: 'textScore' } })
        .limit(30)
        .lean<(VendorDocument & { score: number })[]>();

      const maxKobo = intent.priceMaxNaira !== null ? intent.priceMaxNaira * 100 : null;
      const wantedArea = intent.area?.toLowerCase();
      const ranked = candidates
        .flatMap((v) => {
          const boost = wantedArea && v.area?.toLowerCase().includes(wantedArea) ? 1 : 0;
          return v.listings
            .filter((l) => l.available && (maxKobo === null || l.priceMinKobo === undefined || l.priceMinKobo <= maxKobo))
            .map((l) => {
              const hay = `${l.description} ${l.keywords.join(' ')}`.toLowerCase();
              const hits = terms.filter((t) => hay.includes(t)).length;
              return { v, listing: l, boost, hits, hasImage: l.imageMediaId ? 1 : 0 };
            })
            .filter((x) => x.hits > 0);
        })
        .sort((a, b) => b.hasImage - a.hasImage || b.boost - a.boost || b.hits - a.hits || b.v.score - a.v.score)
        .slice(0, RESULTS);

      hits = await Promise.all(
        ranked.map(async ({ v, listing }) => ({
          vendorName: clean(v.name, 60) || 'Vendor',
          waId: v.waId,
          area: v.area ? clean(v.area, 60) : null,
          description: clean(listing.description, 120),
          priceMinKobo: listing.priceMinKobo ?? null,
          priceMaxKobo: listing.priceMaxKobo ?? null,
          imageMediaId: listing.imageMediaId ?? null,
          link: await this.createLink(v._id, buyerWaId),
        })),
      );
    }

    await this.searchEvents.updateOne(
      { wamid },
      { $setOnInsert: { wamid, buyerWaId, queryText: clean(queryText, 300), resultCount: hits.length, createdAt: new Date() } },
      { upsert: true },
    );
    return hits;
  }

  /** Returns a token for a tracked redirect to the vendor's chat. */
  private async createLink(vendorId: Types.ObjectId, buyerWaId: string): Promise<string> {
    const token = randomBytes(16).toString('base64url');
    await this.leads.create({ token, vendorId, buyerWaId });
    return token;
  }

  /** Erases everything stored about this WhatsApp number. */
  /** Returns a vendor's saved profile (name, area, listing count), or null if not registered. */
  async findByWaId(waId: string): Promise<{ name?: string; area?: string; listingCount: number } | null> {
    const v = await this.vendors.findOne({ waId, status: 'active' }).lean<VendorDocument>();
    if (!v) return null;
    return { name: v.name, area: v.area, listingCount: v.listings.filter((l) => l.available).length };
  }

  async eraseAll(waId: string): Promise<void> {
    const vendor = await this.vendors.findOne({ waId }, { _id: 1 }).lean();
    if (vendor) await this.leads.deleteMany({ vendorId: vendor._id });
    await Promise.all([
      this.vendors.deleteOne({ waId }),
      this.leads.deleteMany({ buyerWaId: waId }),
      this.searchEvents.deleteMany({ buyerWaId: waId }),
    ]);
  }
}

function pickListing(listings: Listing[], terms: string[], maxKobo: number | null): Listing | null {
  const words = new Set(terms.flatMap((t) => t.split(/\s+/)));
  let best: { l: Listing; score: number } | null = null;
  for (const l of listings) {
    if (!l.available) continue;
    if (maxKobo !== null && l.priceMinKobo !== undefined && l.priceMinKobo > maxKobo) continue;
    const hay = new Set([...l.keywords, ...l.description.toLowerCase().split(/\W+/)]);
    const score = [...words].filter((w) => hay.has(w)).length;
    if (!best || score > best.score) best = { l, score };
  }
  return best && best.score > 0 ? best.l : null;
}
