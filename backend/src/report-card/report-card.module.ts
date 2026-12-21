import { Module } from '@nestjs/common';
import { MarketModule } from '../market/market.module';
import { PnlModule } from '../pnl/pnl.module';
import { ReportCardController } from './report-card.controller';
import { ReportCardService } from './report-card.service';

/**
 * The weekly report card in the app (API only). The worker loads
 * ReportCardSendService and its processor, which send it at the weekend.
 */
@Module({
  imports: [MarketModule, PnlModule],
  controllers: [ReportCardController],
  providers: [ReportCardService],
})
export class ReportCardModule {}
