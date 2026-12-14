import { Controller, Get, NotFoundException, Param, Redirect } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LeadLink, Vendor } from '../database/schemas.js';

/** Tracked link: counts the click, then sends the buyer to the vendor's WhatsApp chat. */
@Controller('l')
export class LeadsController {
  constructor(
    @InjectModel(LeadLink.name) private readonly leads: Model<LeadLink>,
    @InjectModel(Vendor.name) private readonly vendors: Model<Vendor>,
  ) {}

  @Get(':token')
  @Redirect()
  async follow(@Param('token') token: string): Promise<{ url: string; statusCode: number }> {
    if (!/^[A-Za-z0-9_-]{16,32}$/.test(token)) throw new NotFoundException();
    const link = await this.leads.findOneAndUpdate({ token }, { $inc: { clicks: 1 } }).lean();
    if (!link) throw new NotFoundException();
    const vendor = await this.vendors.findOne({ _id: link.vendorId, status: 'active' }, { waId: 1 }).lean();
    if (!vendor) throw new NotFoundException();
    // Target is built only from the stored vendor id, never from user-supplied input.
    const text = encodeURIComponent('Hi, I found you on SabiMarket.');
    return { url: `https://wa.me/${vendor.waId}?text=${text}`, statusCode: 302 };
  }
}
