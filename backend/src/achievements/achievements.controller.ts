import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { User } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { NoticeGateExempt } from '../privacy/notice-gate.decorator';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { AchievementsService } from './achievements.service';
import { AchievementPrefsDto } from './dto/achievement-prefs.dto';

@Controller('achievements')
@UseGuards(JwtAuthGuard)
export class AchievementsController {
  constructor(
    private readonly achievements: AchievementsService,
    private readonly gate: NoticeGateService,
  ) {}

  /// Returns every badge with the caller's unlocked flag + timestamp. The
  /// client maps these ids onto its visual catalog. Evaluation is refreshed
  /// server-side on each call.
  @Get()
  get(@CurrentUser() user: User) {
    return this.achievements.getForUser(user.id);
  }

  /// Badge unlock emails (Settings › Badges in the app), off by default.
  /// Open while the notice gate is on, withdraw-only: switching them off is
  /// withdrawing consent (DPDP s.6(4)); switching them on is gated (W7
  /// addendum §5.11.3), like the daily trade summary's channels.
  @Patch('preferences')
  @NoticeGateExempt()
  async setPreferences(
    @CurrentUser() user: User,
    @Body() dto: AchievementPrefsDto,
  ) {
    if (dto.achievementEmails) this.gate.assertOpen(user);
    return {
      achievementEmails: await this.achievements.setEmails(
        user.id,
        dto.achievementEmails,
      ),
    };
  }
}
