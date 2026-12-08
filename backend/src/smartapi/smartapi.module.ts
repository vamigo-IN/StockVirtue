import { Module } from '@nestjs/common';
import { SecretBoxService } from '../common/secret-box';
import { BrokerAccountsService } from './broker-accounts.service';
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
    SecretBoxService,
    BrokerAccountsService,
    SmartApiService,
    LivePricesService,
  ],
  exports: [SmartApiService, LivePricesService, BrokerAccountsService],
})
export class SmartApiModule {}
