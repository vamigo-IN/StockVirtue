import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MarketModule } from '../market/market.module';
import { SmartApiModule } from '../smartapi/smartapi.module';
import { PriceFeedService } from './price-feed.service';
import { RealtimeBusService } from './realtime-bus.service';
import { SmartApiWsService } from './smartapi-ws.service';
import { TickBusService } from './tick-bus.service';
import { TicksGateway } from './ticks.gateway';

@Module({
  imports: [SmartApiModule, MarketModule, JwtModule.register({})],
  providers: [
    TickBusService,
    RealtimeBusService,
    SmartApiWsService,
    PriceFeedService,
    TicksGateway,
  ],
  exports: [TickBusService, RealtimeBusService, SmartApiWsService],
})
export class TicksModule {}
