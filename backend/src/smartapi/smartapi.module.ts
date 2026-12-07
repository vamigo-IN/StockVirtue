import { Module } from '@nestjs/common';
import { LivePricesService } from './live-prices.service';
import { SmartApiClient } from './smartapi.client';
import { SmartApiController } from './smartapi.controller';
import { SmartApiRateLimiter } from './smartapi.rate-limiter';
import { SmartApiService } from './smartapi.service';

@Module({
  controllers: [SmartApiController],
  providers: [
    SmartApiClient,
    SmartApiRateLimiter,
    SmartApiService,
    LivePricesService,
  ],
  exports: [SmartApiService, LivePricesService],
})
export class SmartApiModule {}
