import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { PortfolioModule } from '../portfolio/portfolio.module';
import { OrganizerAdminService } from './organizer-admin.service';
import { OrganizerAuthGuard } from './organizer-auth.guard';
import { OrganizerAuthService } from './organizer-auth.service';
import { OrganizerTournamentsService } from './organizer-tournaments.service';
import { OrganizerController } from './organizer.controller';
import { TournamentLifecycleService } from './tournament-lifecycle.service';
import { TournamentNoticesService } from './tournament-notices.service';
import { TournamentsController } from './tournaments.controller';
import { TournamentsService } from './tournaments.service';

/// Hosted tournaments: organizers (colleges, clubs, companies) apply on the
/// website, the platform admin approves them, and they run public or
/// private tournaments with their own capital and rules. Participants join
/// in the app and trade a separate tournament account (a hidden `users` row
/// with `accountOfId` set), so the order engine is the same one.
///
/// Prisma, Redis and Mail are global modules. TradingAccountGuard (used by
/// the orders, portfolio and wallet controllers) needs only Prisma, so those
/// modules don't import this one.
@Module({
  imports: [PortfolioModule, OrdersModule, NotificationsModule],
  controllers: [TournamentsController, OrganizerController],
  providers: [
    TournamentsService,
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
