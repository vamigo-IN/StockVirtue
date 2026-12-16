import { Module } from '@nestjs/common';
import { RedisModule } from '../redis/redis.module';
import { SmartApiModule } from '../smartapi/smartapi.module';
import { CompanyDirectoryService } from './company-directory.service';
import { HOLIDAYS_AUTO_FETCH, HolidaysService } from './holidays.service';
import { IndexRangesService } from './index-ranges.service';
import { MarketController } from './market.controller';
import { MarketService } from './market.service';
import { ScripMasterService } from './scrip-master.service';

@Module({
  imports: [SmartApiModule, RedisModule],
  controllers: [MarketController],
  providers: [
    MarketService,
    ScripMasterService,
    HolidaysService,
    // The API fetches NSE's holiday list when a year is missing from the
    // saved one; the worker's HolidaysService only reads the saved list.
    { provide: HOLIDAYS_AUTO_FETCH, useValue: true },
    CompanyDirectoryService,
    IndexRangesService,
  ],
  exports: [
    MarketService,
    ScripMasterService,
    HolidaysService,
    CompanyDirectoryService,
  ],
})
export class MarketModule {}
