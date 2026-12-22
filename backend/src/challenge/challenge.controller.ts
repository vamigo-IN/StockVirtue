import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { User } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { istDate } from '../common/market-calendar';
import { isMonth } from './challenge-rules';
import {
  AnswerDailyDto,
  ChallengeNotifyDto,
  ClaimChallengeBonusDto,
} from './challenge.dto';
import { ChallengeService } from './challenge.service';

/** What apps up to 1.7 get: they hide the Nifty challenge they knew. */
const RETIRED = { enabled: false } as const;
const UPDATE_APP =
  'The daily challenge has new questions. Update the app to play.';

/** The daily challenge, always for the person (never a tournament account). */
@Controller('challenge')
@UseGuards(JwtAuthGuard)
export class ChallengeController {
  constructor(private readonly challenge: ChallengeService) {}

  /// The day's question, the caller's answer, the last result, streak,
  /// month so far and the bonus wallet (the Quiz tab, app 1.8 on).
  @Get('daily')
  daily(@CurrentUser() user: User) {
    return this.challenge.view(user.id);
  }

  @Post('daily/answer')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  answer(@CurrentUser() user: User, @Body() dto: AnswerDailyDto) {
    return this.challenge.answer(user.id, dto.day, dto.pick);
  }

  /// The morning's last call and the result push.
  @Patch('daily/notifications')
  async notify(@CurrentUser() user: User, @Body() dto: ChallengeNotifyDto) {
    await this.challenge.setNotify(user.id, dto.on);
    return this.challenge.view(user.id);
  }

  /// A ticket for the rewarded ad that redeems the bonus waiting.
  @Post('bonus/ticket')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  bonusTicket(@CurrentUser() user: User) {
    return this.challenge.bonusTicket(user.id);
  }

  /// Redeems the bonus waiting: with the ad's ticket, or without an ad when
  /// none could be shown and the admin allows it.
  @Post('bonus/claim')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  claim(@CurrentUser() user: User, @Body() dto: ClaimChallengeBonusDto) {
    return this.challenge.claimBonus(user.id, dto);
  }

  /// A month's board: right answers, most first. This month by default.
  @Get('board')
  board(@CurrentUser() user: User, @Query('month') month?: string) {
    const which = month ?? istDate(Date.now()).slice(0, 7);
    if (!isMonth(which)) {
      throw new BadRequestException('The month looks like 2026-12.');
    }
    return this.challenge.board(user.id, which);
  }

  // ─── Apps up to 1.7 (the Nifty question) ──────────────────────────

  @Get()
  retired() {
    return RETIRED;
  }

  @Post('answer')
  retiredAnswer(): never {
    throw new ConflictException(UPDATE_APP);
  }

  @Patch('notifications')
  async retiredNotify(
    @CurrentUser() user: User,
    @Body() dto: ChallengeNotifyDto,
  ) {
    await this.challenge.setNotify(user.id, dto.on);
    return RETIRED;
  }
}
