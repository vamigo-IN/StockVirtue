import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { User } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TournamentsService } from './tournaments.service';

/**
 * Hosted tournaments in the app. Trading in one goes through the usual
 * order, portfolio and wallet routes with the x-sv-account header (see
 * trading-account.ts).
 */
@Controller('tournaments')
@UseGuards(JwtAuthGuard)
export class TournamentsController {
  constructor(private readonly tournaments: TournamentsService) {}

  /** Public tournaments anyone can join (and recently ended ones). */
  @Get('public')
  listPublic(@CurrentUser() user: User) {
    return this.tournaments.listPublic(user.id);
  }

  /** The tournaments I'm in, with where I stand. */
  @Get('mine')
  mine(@CurrentUser() user: User) {
    return this.tournaments.listMine(user.id);
  }

  /** A tournament by its join code, to look at before joining. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('code/:code')
  byCode(@CurrentUser() user: User, @Param('code') code: string) {
    return this.tournaments.previewByCode(user.id, code);
  }

  /** The tournament, its rules and its leaderboard. */
  @Get(':id')
  detail(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tournaments.detail(user.id, id);
  }

  /** Joins: { code (private ones), answer, acceptRules: true }. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/join')
  @HttpCode(200)
  join(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: { code?: unknown; answer?: unknown; acceptRules?: unknown },
  ) {
    return this.tournaments.join(user.id, id, body ?? {});
  }

  /** Puts the right name on my certificate: { name }. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/certificate/name')
  @HttpCode(200)
  renameCertificate(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { name?: unknown },
  ) {
    return this.tournaments.renameCertificate(user.id, id, body?.name);
  }

  @Post(':id/leave')
  @HttpCode(200)
  leave(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tournaments.leave(user.id, id);
  }
}
