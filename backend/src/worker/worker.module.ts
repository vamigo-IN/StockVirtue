import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  SignupRemindersProcessor,
  SignupRemindersService,
} from '../admin/signup-reminders';
import { AiAutoDraftService } from '../ai/ai-auto-draft.service';
import { AiQueue } from '../ai/ai-queue';
import { AiRunner } from '../ai/ai-runner.service';
import { AiSettingsService } from '../ai/ai-settings.service';
import { AiProcessor, AiScheduler } from '../ai/ai.processor';
import { AuditModule } from '../audit/audit.module';
import { ChallengePushService } from '../challenge/challenge-push.service';
import {
  ChallengeProcessor,
  ChallengeScheduler,
} from '../challenge/challenge.processor';
import { SecretBoxService } from '../common/secret-box';
import configuration from '../config/configuration';
import { validationSchema } from '../config/validation.schema';
import { FirebaseAdminService } from '../firebase/firebase-admin.service';
import { AutoStoryService } from '../ingestion/auto-stories.service';
import { EditorAlertsService } from '../ingestion/editor-alerts.service';
import {
  IngestProcessor,
  IngestScheduler,
} from '../ingestion/ingest.processor';
import { IngestService } from '../ingestion/ingest.service';
import { SourcePicturesService } from '../ingestion/source-pictures.service';
import { StockMatcherService } from '../ingestion/stock-matcher.service';
import { MailModule } from '../mail/mail.module';
import { CompanyDirectoryService } from '../market/company-directory.service';
import { HolidaysService } from '../market/holidays.service';
import { LiveCache } from '../newsroom/live/live-cache';
import { LiveBlogLinks } from '../newsroom/live/live-links';
import { LiveBlogSweep } from '../newsroom/live/live-sweep';
import { MediaService } from '../newsroom/media/media.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AccountErasureService } from '../privacy/account-erasure.service';
import { ConsentService } from '../privacy/consent.service';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { PrivacyNoticeService } from '../privacy/privacy-notice.service';
import { PrivacyRetentionService } from '../privacy/privacy-retention.service';
import { PrivacyService } from '../privacy/privacy.service';
import { IndexNowService } from '../newsroom/public/indexnow.service';
import { NewsCache } from '../newsroom/public/news-cache';
import { SiteRevalidator } from '../newsroom/public/site-revalidator';
import { ArticlePublisher } from '../newsroom/publishing/article-publisher';
import { BreakingExpiry } from '../newsroom/publishing/breaking-expiry';
import {
  PublishingProcessor,
  PublishingScheduler,
} from '../newsroom/publishing/publishing.processor';
import {
  NewsPushProcessor,
  NewsPushScheduler,
} from '../newsroom/push/news-push.processor';
import { NewsPushService } from '../newsroom/push/news-push.service';
import { PnlModule } from '../pnl/pnl.module';
import { PrismaModule } from '../prisma/prisma.module';
import { QueueModule, QUEUES } from '../queue/queue.module';
import { RedisModule } from '../redis/redis.module';
import { ReportCardSendService } from '../report-card/report-card-send.service';
import {
  ReportCardProcessor,
  ReportCardScheduler,
} from '../report-card/report-card.processor';
import { ReportCardService } from '../report-card/report-card.service';
import { SocialClients } from '../social/networks/clients';
import { SocialAccountsService } from '../social/social-accounts.service';
import { SocialPostsService } from '../social/social-posts.service';
import { SocialProcessor, SocialScheduler } from '../social/social.processor';
import { SocialSetupService } from '../social/social-setup.service';
import { GoogleSearchConsole } from '../search-console/google-search-console';
import {
  SearchConsoleProcessor,
  SearchConsoleScheduler,
} from '../search-console/search-console.processor';
import { SearchConsoleService } from '../search-console/search-console.service';
import { StorageService } from '../storage/storage.service';
import { RealtimeBusService } from '../ticks/realtime-bus.service';
import {
  TradeSummaryProcessor,
  TradeSummaryScheduler,
} from '../trade-summary/trade-summary.processor';
import { SUMMARY_NOTIFIER } from '../trade-summary/trade-summary.in-app';
import { TradeSummaryService } from '../trade-summary/trade-summary.service';
import {
  MaintenanceProcessor,
  MaintenanceScheduler,
} from './maintenance.processor';

/**
 * The newsroom worker process (src/worker.ts). It must load ONLY newsroom
 * modules: the trading engine's timers (settlement, auto square-off,
 * snapshots, room lifecycle) live in the API process and assume they run
 * exactly once, and the worker must never open its own Angel One connection.
 * worker.module.spec.ts enforces this. The company directory (NSE's list of
 * company names, for stock mapping) is provided on its own: it has no broker
 * dependencies and reads the API's cached copy. News pushes need only the
 * Firebase Admin credentials (FirebaseAdminService), not the notifications
 * module, which belongs to the API. Likewise the market calendar
 * (HolidaysService: the holiday list the API saved, no broker, no NSE fetch)
 * for the daily trade summary, which also uses the centralised P&L
 * (PnlModule: Prisma only) and, for its in-app channel, NotificationsService
 * with just what it needs (Firebase for the push, RealtimeBusService to
 * reach an open app through the API's sockets over Redis), not the
 * notifications module, which belongs to the API. The daily challenge's
 * pushes need the same calendar and Firebase only: the API settles the day.
 * The weekly report card uses what the daily summary does. The worker also
 * sends all bulk email, including the admin console's "finish signing up"
 * reminders (Prisma and mail only, not the admin module).
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema,
      validationOptions: { libraryOptions: { abortEarly: false } },
      cache: true,
    }),
    PrismaModule,
    AuditModule,
    RedisModule,
    // Email: both lanes. The API works the code lane too (BullMQ gives each
    // job to one worker), so codes still go out while this process is down.
    MailModule.forRoot({ consume: ['priority', 'bulk'] }),
    QueueModule,
    // The centralised P&L (the daily trade summary's in-app numbers).
    PnlModule,
    BullModule.registerQueue({ name: QUEUES.maintenance }),
    BullModule.registerQueue({ name: QUEUES.publishing }),
    BullModule.registerQueue({ name: QUEUES.ingest }),
    BullModule.registerQueue({ name: QUEUES.ai }),
    BullModule.registerQueue({ name: QUEUES.push }),
    BullModule.registerQueue({ name: QUEUES.social }),
    BullModule.registerQueue({ name: QUEUES.searchConsole }),
    BullModule.registerQueue({ name: QUEUES.tradeSummary }),
    BullModule.registerQueue({ name: QUEUES.signupReminders }),
    BullModule.registerQueue({ name: QUEUES.challenge }),
    BullModule.registerQueue({ name: QUEUES.reportCard }),
  ],
  providers: [
    MaintenanceProcessor,
    MaintenanceScheduler,
    // Privacy retention (DPDP Act): erasing deleted and unused accounts.
    ConsentService,
    PrivacyService,
    AccountErasureService,
    PrivacyRetentionService,
    ArticlePublisher,
    // Breaking news ends 24 hours after it started (a 2-minute sweep).
    BreakingExpiry,
    IndexNowService,
    NewsCache,
    SiteRevalidator,
    LiveCache,
    LiveBlogLinks,
    LiveBlogSweep,
    PublishingProcessor,
    PublishingScheduler,
    // News ingestion
    SecretBoxService,
    CompanyDirectoryService,
    StockMatcherService,
    EditorAlertsService,
    // Pictures from licensed sources go into the media library.
    MediaService,
    SourcePicturesService,
    AutoStoryService,
    IngestService,
    IngestProcessor,
    IngestScheduler,
    // AI assistant
    AiSettingsService,
    AiQueue,
    AiAutoDraftService,
    AiRunner,
    AiProcessor,
    AiScheduler,
    // News pushes (FCM only needs its credentials; storage builds image links)
    FirebaseAdminService,
    StorageService,
    NewsPushService,
    NewsPushProcessor,
    NewsPushScheduler,
    // Stories to the newsroom's social media accounts (a 30-second sweep)
    // and their sign-ins kept fresh: the database, Redis and the networks'
    // APIs only.
    SocialClients,
    SocialSetupService,
    SocialAccountsService,
    SocialPostsService,
    SocialProcessor,
    SocialScheduler,
    // Whether Google has indexed each story (a 10-minute sweep): the
    // database, Redis and Google's Search Console API only.
    GoogleSearchConsole,
    SearchConsoleService,
    SearchConsoleProcessor,
    SearchConsoleScheduler,
    // W7: the current privacy notice version (consent, data exports,
    // erasure) and the app notice gate's switch (news-push audiences),
    // reloaded on the API's Redis message.
    PrivacyNoticeService,
    NoticeGateService,
    // The daily trade summary, by email and in the app (16:00 IST on
    // trading days). Its inbox item goes through NotificationsService
    // (inbox row, a Redis message for an open app, FCM push).
    RealtimeBusService,
    NotificationsService,
    { provide: SUMMARY_NOTIFIER, useExisting: NotificationsService },
    // It reads orders and positions from the database and the market
    // calendar (holidays and special sessions, from Redis and the
    // database), never the order engine or the broker.
    HolidaysService,
    TradeSummaryService,
    TradeSummaryProcessor,
    TradeSummaryScheduler,
    // "Finish signing up" emails the admin console queued (Users page):
    // one email per person on the bulk lane, counted in signup_reminders.
    SignupRemindersService,
    SignupRemindersProcessor,
    // The daily challenge's reminder (8:45 IST) and results.
    ChallengePushService,
    ChallengeProcessor,
    ChallengeScheduler,
    // The weekly report card (9:30 IST, Saturday or Sunday).
    ReportCardService,
    ReportCardSendService,
    ReportCardProcessor,
    ReportCardScheduler,
  ],
})
export class WorkerModule {}
