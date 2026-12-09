import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentTradingAccount,
  TradingAccount,
  TradingAccountGuard,
} from '../tournaments/trading-account';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PortfolioAnalyticsService } from './portfolio-analytics.service';
import { PortfolioService } from './portfolio.service';

@Controller('portfolio')
@UseGuards(JwtAuthGuard, TradingAccountGuard)
export class PortfolioController {
  constructor(
    private readonly portfolio: PortfolioService,
    private readonly analytics: PortfolioAnalyticsService,
  ) {}

  @Get()
  get(@CurrentTradingAccount() account: TradingAccount) {
    return this.portfolio.getPortfolio(account.userId);
  }

  /// Trailing equity snapshots. `days` controls the window — default 90
  /// is roughly one quarter of trading data, capped at ~5 years.
  @Get('history')
  history(
    @CurrentTradingAccount() account: TradingAccount,
    @Query('days') daysRaw = '90',
  ) {
    const parsed = parseInt(daysRaw, 10);
    const days = Number.isFinite(parsed) && parsed > 0
      ? Math.min(parsed, 1800)
      : 90;
    return this.portfolio.getHistory(account.userId, days);
  }

  /// The broker-style P&L split from the centralised calculation:
  /// realised (before charges), charges, net realised, plus unrealised and
  /// net incl. open for all time. `?period=today` (IST day) or
  /// `?from=YYYY-MM-DD&to=YYYY-MM-DD` (IST, inclusive) for a period, or
  /// `?start=<ISO>&end=<ISO>` for the fills in exactly [start, end) (the
  /// daily trade summary's window: its numbers are this answer's).
  @Get('pnl')
  pnl(
    @CurrentTradingAccount() account: TradingAccount,
    @Query('period') period?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
  ) {
    if (start !== undefined || end !== undefined) {
      if (period !== undefined || from !== undefined || to !== undefined) {
        throw new BadRequestException(
          'Use start and end on their own, without period, from or to',
        );
      }
      const window = parseWindow(start, end);
      return this.portfolio.getPnl(account.userId, window);
    }
    if (period !== undefined && period !== 'today' && period !== 'all') {
      throw new BadRequestException('period must be "today" or "all"');
    }
    for (const d of [from, to]) {
      if (d !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        throw new BadRequestException('Dates must be YYYY-MM-DD');
      }
    }
    if (from && to && from > to) {
      throw new BadRequestException('from must not be after to');
    }
    return this.portfolio.getPnl(account.userId, {
      today: period === 'today',
      from,
      to,
    });
  }

  /// Per-symbol P&L breakdown — drives the "By symbol" tab on the
  /// mobile analytics screen.
  @Get('analytics/by-symbol')
  bySymbol(@CurrentTradingAccount() account: TradingAccount) {
    return this.analytics.perSymbolPnL(account.userId);
  }

  /// Sharpe / Sortino / Max DD / CAGR. Computed from the user's
  /// snapshot history — returns zeros + `points` < 30 when the user
  /// is too new for the math to be meaningful.
  @Get('analytics/risk')
  risk(@CurrentTradingAccount() account: TradingAccount) {
    return this.analytics.riskMetrics(account.userId);
  }

  /// Capital-gains report (FIFO, ST vs LT). Optional date window via
  /// ?from=YYYY-MM-DD&to=YYYY-MM-DD; both default to "all time".
  @Get('analytics/capital-gains')
  capitalGains(
    @CurrentTradingAccount() account: TradingAccount,
    @Query('from') fromRaw?: string,
    @Query('to') toRaw?: string,
  ) {
    const from = parseIsoDate(fromRaw);
    const to = parseIsoDate(toRaw);
    return this.analytics.capitalGains(account.userId, { from, to });
  }
}

/// A full ISO 8601 instant with its zone ("2026-12-01T10:30:00.000Z",
/// "…+05:30"), so a bare date or a local time can't shift the window.
const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/// `start`/`end` of GET /portfolio/pnl: both, valid instants, start first.
export function parseWindow(
  start: string | undefined,
  end: string | undefined,
): { start: Date; end: Date } {
  const parse = (raw: string | undefined) => {
    if (raw === undefined || !INSTANT.test(raw)) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const s = parse(start);
  const e = parse(end);
  if (!s || !e) {
    throw new BadRequestException(
      'start and end must both be ISO 8601 instants with a zone, e.g. 2026-12-01T10:30:00.000Z',
    );
  }
  if (s.getTime() >= e.getTime()) {
    throw new BadRequestException('start must be before end');
  }
  return { start: s, end: e };
}

function parseIsoDate(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
