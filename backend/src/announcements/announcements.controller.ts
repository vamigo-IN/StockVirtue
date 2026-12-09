import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { appView } from './announcements.config';
import { AnnouncementsService } from './announcements.service';

// Unversioned, like the app's other endpoints: /api/app/announcements.
@Controller('app/announcements')
export class AnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  /**
   * The live announcements for the Home banner, in the admin's order, and
   * whether the banner shows the current bonus quiz. The same for everyone.
   */
  @Get()
  @UseGuards(JwtAuthGuard)
  async list() {
    return appView(await this.announcements.current(), new Date());
  }
}
