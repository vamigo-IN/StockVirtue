import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AppConfig } from '../config/configuration';
import { clientInfo } from '../staff/staff-request';
import { CurrentOrganizer, OrganizerAuthGuard } from './organizer-auth.guard';
import {
  OrganizerAuthService,
  type OrganizerPrincipal,
} from './organizer-auth.service';
import {
  OrganizerApplyDto,
  OrganizerEmailDto,
  OrganizerLoginDto,
  OrganizerResendDto,
  OrganizerSetPasswordDto,
  OrganizerTokenDto,
  OrganizerVerifyDto,
} from './organizer.dto';
import { OrganizerProfileService } from './organizer-profile.service';
import { OrganizerTournamentsService } from './organizer-tournaments.service';

/**
 * The organizer portal's API (stockvirtue.com/organizer, through the
 * website's server): applying, signing in, and running tournaments.
 */
@Controller({ path: 'organizer', version: '1' })
export class OrganizerController {
  constructor(
    private readonly auth: OrganizerAuthService,
    private readonly tournaments: OrganizerTournamentsService,
    private readonly profile: OrganizerProfileService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  // ── Applying ────────────────────────────────────────────────────────

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('apply/code')
  @HttpCode(200)
  applyCode(@Body() dto: OrganizerEmailDto, @Req() req: Request) {
    return this.auth.sendApplyCode(dto.email, this.client(req));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('apply')
  @HttpCode(200)
  apply(@Body() dto: OrganizerApplyDto, @Req() req: Request) {
    return this.auth.apply(dto, this.client(req));
  }

  // ── Signing in ──────────────────────────────────────────────────────

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(200)
  login(@Body() dto: OrganizerLoginDto, @Req() req: Request) {
    return this.auth.login(dto.email, dto.password, this.client(req));
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('auth/verify')
  @HttpCode(200)
  verify(@Body() dto: OrganizerVerifyDto, @Req() req: Request) {
    return this.auth.verify(dto.challengeId, dto.code, this.client(req));
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/resend')
  @HttpCode(200)
  resend(@Body() dto: OrganizerResendDto, @Req() req: Request) {
    return this.auth.resend(dto.challengeId, this.client(req));
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/password/forgot')
  @HttpCode(200)
  forgot(@Body() dto: OrganizerEmailDto, @Req() req: Request) {
    return this.auth.requestPasswordReset(dto.email, this.client(req));
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('auth/password/check')
  @HttpCode(200)
  checkLink(@Body() dto: OrganizerTokenDto) {
    return this.auth.checkPasswordLink(dto.token);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/password/set')
  @HttpCode(200)
  setPassword(@Body() dto: OrganizerSetPasswordDto, @Req() req: Request) {
    return this.auth.setPassword(dto.token, dto.password, this.client(req));
  }

  @UseGuards(OrganizerAuthGuard)
  @Get('auth/me')
  me(@CurrentOrganizer() organizer: OrganizerPrincipal) {
    return this.auth.me(organizer);
  }

  @UseGuards(OrganizerAuthGuard)
  @Post('auth/logout')
  @HttpCode(200)
  async logout(@CurrentOrganizer() organizer: OrganizerPrincipal) {
    await this.auth.logout(organizer);
    return { ok: true };
  }

  // ── Their page on the website, and their logo ───────────────────────

  @UseGuards(OrganizerAuthGuard)
  @Get('profile')
  page(@CurrentOrganizer() organizer: OrganizerPrincipal) {
    return this.profile.view(organizer.organizerId);
  }

  /** The words about them on their page: { about }. */
  @UseGuards(OrganizerAuthGuard)
  @Patch('profile')
  saveAbout(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Body() body: { about?: unknown },
  ) {
    return this.profile.saveAbout(organizer.organizerId, body?.about);
  }

  /** The logo itself (the image's bytes as the request's body). */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(OrganizerAuthGuard)
  @Put('profile/logo')
  setLogo(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Req() req: Request,
  ) {
    return this.profile.setLogo(organizer.organizerId, req);
  }

  @UseGuards(OrganizerAuthGuard)
  @Delete('profile/logo')
  removeLogo(@CurrentOrganizer() organizer: OrganizerPrincipal) {
    return this.profile.removeLogo(organizer.organizerId);
  }

  // ── Tournaments ─────────────────────────────────────────────────────

  @UseGuards(OrganizerAuthGuard)
  @Get('tournaments')
  list(@CurrentOrganizer() organizer: OrganizerPrincipal) {
    return this.tournaments.list(organizer.organizerId);
  }

  @UseGuards(OrganizerAuthGuard)
  @Post('tournaments')
  create(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Body() body: Record<string, unknown>,
  ) {
    return this.tournaments.create(organizer.organizerId, body);
  }

  @UseGuards(OrganizerAuthGuard)
  @Get('tournaments/:id')
  detail(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tournaments.detail(organizer.organizerId, id);
  }

  @UseGuards(OrganizerAuthGuard)
  @Patch('tournaments/:id')
  update(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.tournaments.update(organizer.organizerId, id, body);
  }

  /** Deletes a tournament that hasn't started (everyone in it is told). */
  @UseGuards(OrganizerAuthGuard)
  @Delete('tournaments/:id')
  remove(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tournaments.remove(organizer.organizerId, id);
  }

  /** Calls off a live tournament: { reason }. */
  @UseGuards(OrganizerAuthGuard)
  @Post('tournaments/:id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { reason?: unknown },
  ) {
    return this.tournaments.cancel(organizer.organizerId, id, body?.reason);
  }

  @UseGuards(OrganizerAuthGuard)
  @Post('tournaments/:id/participants/:entryId/remove')
  @HttpCode(200)
  removeParticipant(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: { reason?: unknown },
  ) {
    return this.tournaments.setParticipant(
      organizer.organizerId,
      id,
      entryId,
      'remove',
      body?.reason,
    );
  }

  @UseGuards(OrganizerAuthGuard)
  @Post('tournaments/:id/participants/:entryId/restore')
  @HttpCode(200)
  restoreParticipant(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
  ) {
    return this.tournaments.setParticipant(
      organizer.organizerId,
      id,
      entryId,
      'restore',
    );
  }

  /** The standings as CSV: { filename, csv }. */
  @UseGuards(OrganizerAuthGuard)
  @Get('tournaments/:id/export')
  export(
    @CurrentOrganizer() organizer: OrganizerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tournaments.exportCsv(organizer.organizerId, id);
  }

  private client(req: Request) {
    return clientInfo(req, this.config.get('site', { infer: true }).adminKey);
  }
}
