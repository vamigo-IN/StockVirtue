import { Module } from '@nestjs/common';
import { AcademyContentModule } from '../learn/academy-content.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PnlModule } from '../pnl/pnl.module';
import { AchievementsController } from './achievements.controller';
import { AchievementsService } from './achievements.service';

/// MailService is global; NotificationsModule provides the push sender.
/// Exports AchievementsService so OrdersService, ReferralsService, the daily
/// snapshot, and LearnService can trigger re-evaluation on their hooks.
@Module({
  // AcademyContentModule: the published lessons (the graduate badge).
  imports: [NotificationsModule, PnlModule, AcademyContentModule],
  controllers: [AchievementsController],
  providers: [AchievementsService],
  exports: [AchievementsService],
})
export class AchievementsModule {}
