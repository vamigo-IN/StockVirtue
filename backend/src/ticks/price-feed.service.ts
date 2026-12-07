import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Exchange, isExchange } from '../common/exchange';
import { AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { SmartApiWsService } from './smartapi-ws.service';

/** The broker's limit on instruments streaming on one feed connection. */
export const FEED_TOKEN_LIMIT = 1_000;
/** Kept free for screens that open between refreshes. */
export const SCREEN_HEADROOM = 100;
const REFRESH_MS = 60_000;
const FIRST_REFRESH_MS = 5_000;

/**
 * Keeps the instruments users hold, then those on watchlists, streaming on
 * the broker's live feed for LivePricesService: most-held first, in Quote
 * mode (no depth). Portfolio, the leaderboard, rooms, watchlists and market
 * orders then price them without a REST call each.
 *
 * Screens come first. The feed carries at most FEED_TOKEN_LIMIT instruments,
 * so this takes what's left after those open on screens, less some room for
 * more to open, and at most SMARTAPI_PRICE_FEED_MAX (0 turns it off). What
 * doesn't fit is priced over REST, as before.
 */
@Injectable()
export class PriceFeedService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PriceFeedService.name);
  private readonly max: number;
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private running = false;
  private reported = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ws: SmartApiWsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.max = config.get('smartapi', { infer: true }).priceFeedMax;
  }

  onModuleInit() {
    if (!this.ws.isEnabled() || this.max <= 0) return;
    this.first = setTimeout(() => void this.refresh(), FIRST_REFRESH_MS);
    this.first.unref?.();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  /** Never throws: it runs on a timer. */
  async refresh(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const budget = Math.min(
        this.max,
        FEED_TOKEN_LIMIT - SCREEN_HEADROOM - this.ws.screenCount(),
      );
      const picked = budget > 0 ? await this.pick(budget) : [];
      this.ws.setPriceFeed(picked);
      const line = `Price feed: ${picked.length} held or watched instrument(s) streaming (room for ${Math.max(budget, 0)})`;
      if (this.reported) this.logger.debug(line);
      else this.logger.log(line);
      this.reported = true;
    } catch (err) {
      this.logger.warn(`Price feed refresh failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Held instruments by number of holders, then watched ones by watchers. */
  private async pick(
    budget: number,
  ): Promise<{ exchange: Exchange; token: string }[]> {
    const [held, watched] = await Promise.all([
      this.prisma.position.groupBy({
        by: ['exchange', 'symboltoken'],
        where: { quantity: { not: 0 } },
        _count: { _all: true },
      }),
      this.prisma.watchlistItem.groupBy({
        by: ['exchange', 'symboltoken'],
        _count: { _all: true },
      }),
    ]);
    const out: { exchange: Exchange; token: string }[] = [];
    const seen = new Set<string>();
    for (const rows of [held, watched]) {
      const ranked = [...rows].sort((a, b) => b._count._all - a._count._all);
      for (const r of ranked) {
        if (out.length >= budget) return out;
        if (!isExchange(r.exchange)) continue;
        const key = `${r.exchange}:${r.symboltoken}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ exchange: r.exchange, token: r.symboltoken });
      }
    }
    return out;
  }
}
