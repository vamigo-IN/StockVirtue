import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AlertStatus, Prisma, User } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Exchange, isExchange } from '../common/exchange';
import { rupeesToPaise } from '../common/money';
import { ScripMasterService } from '../market/scrip-master.service';
import { NoticeGateExempt } from '../privacy/notice-gate.decorator';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { PrismaService } from '../prisma/prisma.service';
import { AlertWatcherService } from './alert-watcher.service';
import { NotificationsService } from './notifications.service';
import { CreateAlertDto } from './dto/create-alert.dto';
import { RegisterDeviceDto } from './dto/register-device.dto';
import { UpdatePrefsDto } from './dto/update-prefs.dto';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scripMaster: ScripMasterService,
    private readonly watcher: AlertWatcherService,
    private readonly notifications: NotificationsService,
    private readonly gate: NoticeGateService,
  ) {}

  // ── Inbox ────────────────────────────────────────────────────────

  /** The caller's notification history, newest first. */
  @Get()
  inbox(@CurrentUser() user: User) {
    return this.notifications.list(user.id);
  }

  @Get('unread-count')
  async unreadCount(@CurrentUser() user: User) {
    return { count: await this.notifications.unreadCount(user.id) };
  }

  @Post('read-all')
  async readAll(@CurrentUser() user: User) {
    await this.notifications.markAllRead(user.id);
    return { ok: true };
  }

  @Post(':id/read')
  async read(@CurrentUser() user: User, @Param('id') id: string) {
    await this.notifications.markRead(user.id, id);
    return { ok: true };
  }

  /**
   * Clear all: the caller's notifications go for good. With `before` (an ISO
   * time: the newest one the app showed), only those up to it, so one that
   * arrives while the person taps Clear isn't lost unseen.
   */
  @Delete()
  async removeAll(
    @CurrentUser() user: User,
    @Query('before') before?: string,
  ) {
    const cut = before ? new Date(before) : undefined;
    if (cut && Number.isNaN(cut.getTime())) {
      throw new BadRequestException('before must be an ISO date and time');
    }
    const deleted = await this.notifications.removeAll(user.id, cut);
    return { ok: true, deleted };
  }

  /** One notification swiped away. Someone else's id deletes nothing. */
  @Delete(':id')
  async remove(@CurrentUser() user: User, @Param('id') id: string) {
    const deleted = await this.notifications.remove(user.id, id);
    return { ok: true, deleted };
  }

  // ── Device tokens ────────────────────────────────────────────────

  @Post('devices')
  async registerDevice(
    @CurrentUser() user: User,
    @Body() dto: RegisterDeviceDto,
  ) {
    const device = await this.prisma.deviceToken.upsert({
      where: { token: dto.token },
      update: {
        userId: user.id,
        platform: dto.platform,
        lastSeenAt: new Date(),
      },
      create: {
        userId: user.id,
        token: dto.token,
        platform: dto.platform,
      },
    });
    return { id: device.id, platform: device.platform };
  }

  // Open while the notice gate is on: signing out removes the phone's push
  // token first, "while the session can still say so" (W7 addendum §5.11.3).
  @Delete('devices/:token')
  @NoticeGateExempt()
  async unregisterDevice(
    @CurrentUser() user: User,
    @Param('token') token: string,
  ) {
    await this.prisma.deviceToken.deleteMany({
      where: { token, userId: user.id },
    });
    return { ok: true };
  }

  // ── Summary and report card preferences ──────────────────────────

  // The daily trade summary's channels, `tradeEmails` (email; the account's
  // `tradeEmailsOptIn`) and `tradeSummaryInApp` (inbox + push), and the
  // weekly report card's, `weeklyReportEmail` and `weeklyReportInApp`. Any
  // of them per call; the answer has them all. Open while the notice gate is
  // on, withdraw-only: switching a channel off is withdrawing consent (DPDP
  // s.6(4)); switching one on is gated (W7 addendum §5.11.3).
  @Patch('preferences')
  @NoticeGateExempt()
  async setPreferences(@CurrentUser() user: User, @Body() dto: UpdatePrefsDto) {
    if (
      dto.tradeEmails !== undefined &&
      dto.tradeEmailsOptIn !== undefined &&
      dto.tradeEmails !== dto.tradeEmailsOptIn
    ) {
      throw new BadRequestException(
        'tradeEmails and tradeEmailsOptIn disagree: send one of them',
      );
    }
    // Those left out stay as they are.
    const changes = {
      tradeEmailsOptIn: dto.tradeEmails ?? dto.tradeEmailsOptIn,
      tradeSummaryInApp: dto.tradeSummaryInApp,
      weeklyReportInApp: dto.weeklyReportInApp,
      weeklyReportEmail: dto.weeklyReportEmail,
    };
    const values = Object.values(changes);
    if (values.every((v) => v === undefined)) {
      throw new BadRequestException(
        'Send tradeEmails, tradeSummaryInApp, weeklyReportInApp or weeklyReportEmail (true or false)',
      );
    }
    if (values.includes(true)) this.gate.assertOpen(user);
    const { tradeEmailsOptIn, ...saved } = await this.prisma.user.update({
      where: { id: user.id },
      data: changes,
      select: {
        tradeEmailsOptIn: true,
        tradeSummaryInApp: true,
        weeklyReportInApp: true,
        weeklyReportEmail: true,
      },
    });
    return { tradeEmails: tradeEmailsOptIn, ...saved };
  }

  // ── Price alerts ─────────────────────────────────────────────────

  @Get('alerts')
  list(@CurrentUser() user: User) {
    return this.prisma.priceAlert.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  @Post('alerts')
  async create(@CurrentUser() user: User, @Body() dto: CreateAlertDto) {
    // Cap active alerts per user (mirrors the watchlist-count guard) so one
    // account can't create unbounded rows + in-memory watcher entries.
    const activeCount = await this.prisma.priceAlert.count({
      where: { userId: user.id, status: AlertStatus.ACTIVE },
    });
    if (activeCount >= 100) {
      throw new BadRequestException(
        'You have reached the maximum of 100 active price alerts. Delete some to add more.',
      );
    }
    const exchange = this.parseExchange(dto.exchange ?? 'NSE');
    const inst = this.scripMaster.getInstrument(dto.symbol, exchange);
    if (!inst) {
      throw new NotFoundException(
        `Symbol "${dto.symbol}" not found on ${exchange}`,
      );
    }
    const alert = await this.prisma.priceAlert.create({
      data: {
        userId: user.id,
        symbol: inst.name,
        tradingsymbol: inst.symbol,
        symboltoken: inst.token,
        exchange: inst.exchange,
        condition: dto.condition,
        priceP: rupeesToPaise(dto.price),
        note: dto.note,
      },
    });
    this.watcher.track(alert);
    return alert;
  }

  @Delete('alerts/:id')
  async cancel(@CurrentUser() user: User, @Param('id') id: string) {
    const existing = await this.prisma.priceAlert.findUnique({ where: { id } });
    if (!existing || existing.userId !== user.id) {
      throw new NotFoundException('Alert not found');
    }
    if (existing.status === AlertStatus.ACTIVE) {
      try {
        await this.prisma.priceAlert.update({
          where: { id },
          data: { status: AlertStatus.CANCELLED },
        });
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2025'
        ) {
          throw new NotFoundException('Alert not found');
        }
        throw err;
      }
    }
    this.watcher.untrack(id);
    return { ok: true };
  }

  // For symmetry with limit-watcher debug endpoint.
  @Get('alerts/watcher/status')
  status() {
    return this.watcher.stats();
  }

  private parseExchange(value: string): Exchange {
    const upper = value.toUpperCase();
    if (!isExchange(upper)) {
      throw new BadRequestException(`Invalid exchange "${value}"`);
    }
    return upper;
  }
}
