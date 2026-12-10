import { BullModule } from '@nestjs/bullmq';
import { Module, forwardRef } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { QueueModule, QUEUES } from '../queue/queue.module';
import { SmartApiModule } from '../smartapi/smartapi.module';
import { TicksModule } from '../ticks/ticks.module';
import { WalletModule } from '../wallet/wallet.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PnlModule } from '../pnl/pnl.module';
import { AchievementsModule } from '../achievements/achievements.module';
import { AutoSquareService } from './auto-square.service';
import { CloseReminderService } from './close-reminder.service';
import { ExpirySettlementService } from './expiry-settlement.service';
import { FillsProcessor, FillsScheduler } from './fills.processor';
import { LimitWatcherService } from './limit-watcher.service';
import { ListingMovesService } from './listing-moves.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [
    SmartApiModule,
    MarketModule,
    WalletModule,
    forwardRef(() => TicksModule),
    NotificationsModule,
    AchievementsModule,
    PnlModule,
    // The fills queue: the timed square-off and expiry settlement runs,
    // worked here in the API (they need the order engine and live prices).
    QueueModule,
    BullModule.registerQueue({ name: QUEUES.fills }),
  ],
  controllers: [OrdersController],
  providers: [
    OrdersService,
    LimitWatcherService,
    AutoSquareService,
    ExpirySettlementService,
    CloseReminderService,
    FillsProcessor,
    FillsScheduler,
    ListingMovesService,
  ],
  exports: [
    OrdersService,
    LimitWatcherService,
    AutoSquareService,
    ExpirySettlementService,
  ],
})
export class OrdersModule {}
