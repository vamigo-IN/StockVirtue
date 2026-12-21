import {
  BadRequestException,
  Body,
  Controller,
  Get,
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
import { AnswerChallengeDto, ChallengeNotifyDto } from './challenge.dto';
import { ChallengeService } from './challenge.service';

/** The daily challenge, always for the person (never a tournament account). */
@Controller('challenge')
@UseGuards(JwtAuthGuard)
export class ChallengeController {
  constructor(private readonly challenge: ChallengeService) {}

  /// Today's question, the caller's answer, streak and month so far.
  @Get()
  view(@CurrentUser() user: User) {
    return this.challenge.view(user.id);
  }

  @Post('answer')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  answer(@CurrentUser() user: User, @Body() dto: AnswerChallengeDto) {
    return this.challenge.answer(user.id, dto.day, dto.choice);
  }

  /// The morning reminder and the result push.
  @Patch('notifications')
  notifications(@CurrentUser() user: User, @Body() dto: ChallengeNotifyDto) {
    return this.challenge.setNotify(user.id, dto.on);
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
}
