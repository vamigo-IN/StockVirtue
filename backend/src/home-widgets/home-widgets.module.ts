import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MarketModule } from '../market/market.module';
import { PortfolioModule } from '../portfolio/portfolio.module';
import { SmartApiModule } from '../smartapi/smartapi.module';
import { UsersModule } from '../users/users.module';
import { HomeWidgetsController } from './home-widgets.controller';
import { HomeWidgetsService } from './home-widgets.service';
import { WidgetPricesService } from './widget-prices.service';
import { WidgetTokenGuard, WidgetTokenService } from './widget-token.service';

/** What the app's Android home-screen widgets fetch in the background. */
@Module({
  imports: [
    JwtModule.register({}),
    MarketModule,
    PortfolioModule,
    SmartApiModule,
    UsersModule,
  ],
  controllers: [HomeWidgetsController],
  providers: [
    HomeWidgetsService,
    WidgetPricesService,
    WidgetTokenGuard,
    WidgetTokenService,
  ],
})
export class HomeWidgetsModule {}
