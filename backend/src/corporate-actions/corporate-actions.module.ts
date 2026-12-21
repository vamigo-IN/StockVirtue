import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { PnlModule } from '../pnl/pnl.module';
import { SmartApiModule } from '../smartapi/smartapi.module';
import { WalletModule } from '../wallet/wallet.module';
import { CorporateActionsApplier } from './corporate-actions.applier';
import { CorporateActionsController } from './corporate-actions.controller';
import { CorporateActionsService } from './corporate-actions.service';

/** Splits, bonuses and dividends on the shares people hold (API only). */
@Module({
  imports: [
    MarketModule,
    NotificationsModule,
    OrdersModule,
    PnlModule,
    SmartApiModule,
    WalletModule,
  ],
  controllers: [CorporateActionsController],
  providers: [CorporateActionsApplier, CorporateActionsService],
  exports: [CorporateActionsService],
})
export class CorporateActionsModule {}
