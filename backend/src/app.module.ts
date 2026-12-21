import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppThrottlerGuard } from './common/app-throttler.guard';
import { AppService } from './app.service';
import configuration from './config/configuration';
import { validationSchema } from './config/validation.schema';
import { FirebaseModule } from './firebase/firebase.module';
import { MailModule } from './mail/mail.module';
import { MailAdminModule } from './mail/mail-admin.controller';
import { FeatureFlagsModule } from './feature-flags/feature-flags.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { UsersModule } from './users/users.module';
import { AppUsersModule } from './app-users/app-users.module';
import { PrivacyModule } from './privacy/privacy.module';
import { AuthModule } from './auth/auth.module';
import { AiModule } from './ai/ai.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { MarketDisplayModule } from './market-display/market-display.module';
import { NewsroomModule } from './newsroom/newsroom.module';
import { SocialModule } from './social/social.module';
import { SearchConsoleModule } from './search-console/search-console.module';
import { SmartApiModule } from './smartapi/smartapi.module';
import { MarketModule } from './market/market.module';
import { WatchlistsModule } from './watchlists/watchlists.module';
import { TicksModule } from './ticks/ticks.module';
import { WalletModule } from './wallet/wallet.module';
import { OrdersModule } from './orders/orders.module';
import { ChallengeModule } from './challenge/challenge.module';
import { CorporateActionStateModule } from './corporate-actions/corporate-action-state.module';
import { CorporateActionsModule } from './corporate-actions/corporate-actions.module';
import { PortfolioModule } from './portfolio/portfolio.module';
import { LeaderboardModule } from './leaderboard/leaderboard.module';
import { NotificationsModule } from './notifications/notifications.module';
import { NewsModule } from './news/news.module';
import { HealthModule } from './health/health.module';
import { RoomsModule } from './rooms/rooms.module';
import { ReferralsModule } from './referrals/referrals.module';
import { ReportCardModule } from './report-card/report-card.module';
import { HomeWidgetsModule } from './home-widgets/home-widgets.module';
import { AchievementsModule } from './achievements/achievements.module';
import { LearnModule } from './learn/learn.module';
import { AppAdsModule } from './app-ads/app-ads.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { AdminModule } from './admin/admin.module';
import { SiteModule } from './site/site.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { FeedModule } from './feed/feed.module';
import { IpoModule } from './ipo/ipo.module';
import { RbacModule } from './rbac/rbac.module';
import { AuditModule } from './audit/audit.module';
import { StaffModule } from './staff/staff.module';
import { StorageModule } from './storage/storage.module';
import { SiteContentModule } from './site-content/site-content.module';
import { NoticeGateModule } from './privacy/notice-gate.module';
import { TournamentsModule } from './tournaments/tournaments.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema,
      validationOptions: { libraryOptions: { abortEarly: false } },
      cache: true,
    }),
    // Baseline per-IP rate limit on every HTTP route, and per account on
    // socket messages (defence-in-depth on top of the tight per-endpoint
    // OTP/login throttles). 300 requests / 60s is
    // generous for normal client polling but caps abuse / token-spray. NOTE:
    // in-memory storage — switch to a Redis throttler store for multi-instance.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    PrismaModule,
    FirebaseModule,
    // Email: the API works the one-time-code lane itself, so codes go out
    // even while the worker is down; bulk mail is the worker's.
    MailModule.forRoot({ consume: ['priority'] }),
    // The Email delivery page and the delivery status / alert routes.
    MailAdminModule,
    FeatureFlagsModule,
    RedisModule,
    UsersModule,
    AuthModule,
    SmartApiModule,
    MarketModule,
    WatchlistsModule,
    TicksModule,
    WalletModule,
    OrdersModule,
    // Splits, bonuses and dividends on what people hold, and which stocks'
    // orders and prices wait for one (read by the order engine and the feed).
    CorporateActionStateModule,
    CorporateActionsModule,
    PortfolioModule,
    LeaderboardModule,
    NotificationsModule,
    NewsModule,
    HealthModule,
    RoomsModule,
    // Hosted tournaments: organizers on the website, participants in the app.
    TournamentsModule,
    ReferralsModule,
    AchievementsModule,
    LearnModule,
    // The daily Nifty 50 challenge: question, streak and the month's board.
    ChallengeModule,
    // The weekly report card (the worker sends it at the weekend).
    ReportCardModule,
    // What the app's Android home-screen widgets fetch in the background.
    HomeWidgetsModule,
    // AdMob in the app: ad settings, rewarded-ad tickets, SSV callback.
    AppAdsModule,
    // Public announcements in the app's Home banner.
    AnnouncementsModule,
    AdminModule,
    SiteModule,
    MonitoringModule,
    FeedModule,
    IpoModule,
    // Newsroom foundations (all routes under /api/v1).
    RbacModule,
    AuditModule,
    StaffModule,
    AppUsersModule,
    PrivacyModule,
    NewsroomModule,
    // Social media accounts the newsroom posts stories to (posting itself
    // runs in the worker).
    SocialModule,
    // Whether Google has indexed each story (the checks run in the worker).
    SearchConsoleModule,
    MarketDisplayModule,
    IngestionModule,
    AiModule,
    StorageModule,
    // W7: the admin-managed public site (/api/v1/site, staff/site/content).
    SiteContentModule,
    // W7: the app notice gate inside JwtAuthGuard (global; ships switched off).
    NoticeGateModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Apply the throttler to every HTTP route and socket message (counted
    // per account on sockets: see AppThrottlerGuard).
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
  ],
})
export class AppModule {}
