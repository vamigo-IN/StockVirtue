import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { User } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ReportCardService } from './report-card.service';

/** The weekly report card, always of the person's own account (a hosted
 *  tournament has its results card). */
@Controller('report-card')
@UseGuards(JwtAuthGuard)
export class ReportCardController {
  constructor(private readonly reports: ReportCardService) {}

  /// `week` is its Saturday, 2026-12-19; the last finished week by default.
  @Get()
  view(@CurrentUser() user: User, @Query('week') week?: string) {
    return this.reports.view(user.id, week);
  }
}
