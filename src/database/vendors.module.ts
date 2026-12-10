import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SearchEvent, SearchEventSchema, Vendor, VendorSchema } from './schemas.js';

/** Registers the vendor and search-event collections so their indexes are created at boot. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Vendor.name, schema: VendorSchema },
      { name: SearchEvent.name, schema: SearchEventSchema },
    ]),
  ],
  exports: [MongooseModule],
})
export class VendorsModule {}
