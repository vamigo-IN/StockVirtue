import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { SiteRevalidator } from '../newsroom/public/site-revalidator';
import { OrdersModule } from '../orders/orders.module';
import { PortfolioModule } from '../portfolio/portfolio.module';
import { OrganizerAdminService } from './organizer-admin.service';
import { OrganizerAuthGuard } from './organizer-auth.guard';
import { OrganizerAuthService } from './organizer-auth.service';
import { OrganizerProfileService } from './organizer-profile.service';
import { OrganizerTournamentsService } from './organizer-tournaments.service';
import { OrganizerController } from './organizer.controller';
import { TournamentCertificatesService } from './tournament-certificates.service';
import { TournamentLifecycleService } from './tournament-lifecycle.service';
import { TournamentNoticesService } from './tournament-notices.service';
import { TournamentWebController } from './tournament-web.controller';
import { TournamentWebService } from './tournament-web.service';
import { TournamentsController } from './tournaments.controller';
import { TournamentsService } from './tournaments.service';

/// Hosted tournaments: organizers (colleges, clubs, companies) apply on the
/// website, the platform admin approves them, and they run public or
/// private tournaments with their own capital and rules. Participants join
/// in the app and trade a separate tournament account (a hidden `users` row
/// with `accountOfId` set), so the order engine is the same one.
///
/// When one ends, everyone in it gets a certificate; the website shows the
/// organizers' pages, the standings they choose to show, and checks
/// certificates (TournamentWebController).
///
/// Prisma, Redis, Mail and Storage are global modules; SiteRevalidator (its
/// own instance: it needs only the config) refreshes the website's pages
/// after a change. TradingAccountGuard (used by
/// the orders, portfolio and wallet controllers) needs only Prisma, so those
/// modules don't import this one.
@Module({
  imports: [PortfolioModule, OrdersModule, NotificationsModule],
  controllers: [
    TournamentsController,
    OrganizerController,
    TournamentWebController,
  ],
  providers: [
    TournamentsService,
    TournamentCertificatesService,
    TournamentWebService,
    OrganizerProfileService,
    SiteRevalidator,
    TournamentNoticesService,
    OrganizerAuthService,
    OrganizerAuthGuard,
    OrganizerTournamentsService,
    OrganizerAdminService,
    TournamentLifecycleService,
  ],
  // The admin console's Organizers and Hosted tournaments pages.
  exports: [OrganizerAdminService],
})
export class TournamentsModule {}
