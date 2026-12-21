import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AchievementsModule } from '../achievements/achievements.module';
import { AnnouncementsModule } from '../announcements/announcements.module';
import { AppAdsModule } from '../app-ads/app-ads.module';
import { ChallengeModule } from '../challenge/challenge.module';
import { CorporateActionsModule } from '../corporate-actions/corporate-actions.module';
import { LearnModule } from '../learn/learn.module';
import { MarketModule } from '../market/market.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PnlModule } from '../pnl/pnl.module';
import { PortfolioModule } from '../portfolio/portfolio.module';
import { QueueModule, QUEUES } from '../queue/queue.module';
import { RedisModule } from '../redis/redis.module';
import { RoomsModule } from '../rooms/rooms.module';
import { SiteModule } from '../site/site.module';
import { SmartApiModule } from '../smartapi/smartapi.module';
import { StaffModule } from '../staff/staff.module';
import { TournamentsModule } from '../tournaments/tournaments.module';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { AdminHealthService } from './admin-health.service';
import { AdminRoomsService } from './admin-rooms.service';
import { AdminShieldService } from './admin-shield.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminUsersService } from './admin-users.service';
import { AcademyAdminController } from './academy-admin.controller';
import { AccountsAdminController } from './accounts-admin.controller';
import { AdminController } from './admin.controller';
import { AnnouncementsAdminController } from './announcements-admin.controller';
import { ChallengeAdminController } from './challenge-admin.controller';
import { CorporateActionsAdminController } from './corporate-actions-admin.controller';
import { OrganizersAdminController } from './organizers-admin.controller';
import { RoomsAdminController } from './rooms-admin.controller';

@Module({
  imports: [
    MarketModule,
    SmartApiModule,
    PortfolioModule,
    RedisModule,
    LearnModule,
    AchievementsModule,
    // The App ads page: AdMob settings, the rewarded-ad callback's health.
    AppAdsModule,
    // The Announcements page: public notices in the app's Home banner.
    AnnouncementsModule,
    SiteModule,
    NotificationsModule,
    PnlModule,
    // Newsroom Super Admins are managed here (SuperAdminsService).
    StaffModule,
    // The Organizers and Hosted tournaments pages.
    TournamentsModule,
    // The Rooms page: people's own rooms and room tournaments.
    RoomsModule,
    // The Splits and dividends page.
    CorporateActionsModule,
    // The Daily challenge page.
    ChallengeModule,
    // "Finish signing up" reminders: queued here, sent by the worker.
    QueueModule,
    BullModule.registerQueue({ name: QUEUES.signupReminders }),
  ],
  // The Academy's lessons and bonus quizzes are edited on their own pages,
  // and so are the email and SmartAPI accounts (MailModule is @Global; the
  // SmartAPI accounts come from SmartApiModule).
  controllers: [
    AdminController,
    AcademyAdminController,
    AccountsAdminController,
    AnnouncementsAdminController,
    ChallengeAdminController,
    CorporateActionsAdminController,
    OrganizersAdminController,
    RoomsAdminController,
  ],
  providers: [
    AdminAuditService,
    AdminAuthService,
    AdminGuard,
    AdminHealthService,
    AdminRoomsService,
    // MailModule / RedisModule / MonitoringModule are all @Global — no import
    // needed for AdminShieldService to inject them.
    AdminShieldService,
    AdminStatsService,
    AdminUsersService,
  ],
})
export class AdminModule {}
