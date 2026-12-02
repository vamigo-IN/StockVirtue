import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { OrderProduct } from '@prisma/client';
import {
  addDays,
  calendarOf,
  istDate,
  istInstant,
  istMinutes,
  MarketCalendar,
} from '../common/market-calendar';
import { HolidaysService } from '../market/holidays.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { equitySquareOffMinutes } from './auto-square.service';

/** The reminder goes out this long before NSE and BSE equity close. */
const LEAD_MIN = 20;
/** The timer wakes at least this often to re-plan (portal changes, a new day). */
const RE_PLAN_MS = 60 * 60 * 1000;

/** "3:30 PM" for minutes after IST midnight. */
export function clock12(minutes: number): string {
  const h24 = Math.floor(minutes / 60);
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h}:${String(minutes % 60).padStart(2, '0')} ${h24 >= 12 ? 'PM' : 'AM'}`;
}

/**
 * When the next reminder is due: LEAD_MIN before the day's NSE and BSE close
 * on a day equity trades (15:10 on a regular day; before a special session's
 * close, e.g. Muhurat trading on a Sunday), never on a holiday or a weekend.
 */
export function nextReminderAt(cal: MarketCalendar, now: number): number | null {
  const today = istDate(now);
  for (let i = 0; i < 14; i++) {
    const ymd = addDays(today, i);
    const windows = cal.plan(ymd, 'EQ').windows;
    const last = windows[windows.length - 1];
    if (!last) continue;
    const at = istInstant(ymd, Math.max(last.open, last.close - LEAD_MIN));
    if (at > now) return at;
  }
  return null;
}

/** The reminder's words, from the day's closing times. */
export function reminderBody(opts: {
  intraday: boolean;
  fno: boolean;
  /** Minutes after IST midnight. */
  equityClose: number;
  foClose: number | null;
  squareOff: number | null;
  sessionName: string | null;
}): string {
  const what =
    opts.intraday && opts.fno
      ? 'intraday and F&O positions'
      : opts.intraday
        ? 'intraday (MIS) positions'
        : 'F&O positions';
  const subject =
    opts.sessionName ?? (opts.fno && !opts.intraday ? 'F&O trading' : 'The market');
  const verb = opts.sessionName ? 'ends' : 'closes';
  const foNote =
    opts.fno && opts.foClose !== null && opts.foClose !== opts.equityClose
      ? opts.intraday
        ? ` (F&O at ${clock12(opts.foClose)})`
        : ''
      : '';
  const close =
    opts.fno && !opts.intraday && opts.foClose !== null
      ? opts.foClose
      : opts.equityClose;
  const tail =
    opts.intraday && opts.squareOff !== null
      ? ` Your intraday positions auto-square at ${clock12(opts.squareOff)}.`
      : '';
  return `${subject} ${verb} at ${clock12(close)}${foNote} and you still have open ${what}.${tail}`;
}

/**
 * Self-scheduled job that reminds users holding an open intraday (MIS) or F&O
 * position that the market is about to close. It follows the market calendar:
 * 20 minutes before the day's NSE and BSE close, which is 15:10 on a regular
 * day and 20 minutes before a special session ends (Muhurat trading); no
 * reminder on a holiday or a weekend. Runs in the API process, like the
 * AutoSquareService / ExpirySettlementService timers (no cron dependency).
 */
@Injectable()
export class CloseReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CloseReminderService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private announced: number | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly holidays: HolidaysService,
  ) {}

  onModuleInit() {
    this.scheduleNext();
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }

  private calendar(): MarketCalendar {
    return calendarOf(this.holidays.getCachedHolidayDates());
  }

  private scheduleNext() {
    const now = Date.now();
    const at = nextReminderAt(this.calendar(), now);
    if (at !== null && at !== this.announced) {
      this.announced = at;
      this.logger.log(`Next market-close reminder at ${new Date(at).toISOString()}`);
    }
    const wake = at === null ? now + RE_PLAN_MS : Math.min(at, now + RE_PLAN_MS);
    this.timer = setTimeout(
      () => {
        // Re-planned in the meantime (the calendar changed): just look again.
        if (at === null || Date.now() < at - 1000) return this.scheduleNext();
        void this.run().finally(() => this.scheduleNext());
      },
      Math.max(1000, wake - now),
    );
    this.timer.unref?.();
  }

  async run(): Promise<{ notified: number }> {
    if (this.running) return { notified: 0 };
    this.running = true;
    try {
      // Only while NSE and BSE are trading: never on a holiday or a weekend.
      const now = Date.now();
      const cal = this.calendar();
      const window = cal.currentWindow(now, 'EQ');
      if (!window) {
        this.logger.log('Market-close reminder skipped (market closed now)');
        return { notified: 0 };
      }
      const today = istDate(now);
      const fo = cal.plan(today, 'FO').windows;
      const equityClose = istMinutes(window.end);
      const opts = {
        equityClose,
        foClose: fo.length > 0 ? fo[fo.length - 1].close : null,
        squareOff: equitySquareOffMinutes(cal, today),
        sessionName: window.plan.kind === 'special' ? window.plan.name : null,
      };
      // Users holding an open intraday (MIS) position OR any F&O position.
      const positions = await this.prisma.position.findMany({
        where: {
          user: { status: 'ACTIVE' },
          quantity: { not: 0 },
          OR: [
            { product: OrderProduct.INTRADAY },
            { exchange: 'NFO' },
            { exchange: 'BFO' },
          ],
        },
        select: { userId: true, product: true, exchange: true },
      });
      // Collapse to one reminder per user, noting what they hold.
      const byUser = new Map<string, { intraday: boolean; fno: boolean }>();
      for (const p of positions) {
        const cur = byUser.get(p.userId) ?? { intraday: false, fno: false };
        if (p.product === OrderProduct.INTRADAY) cur.intraday = true;
        if (p.exchange === 'NFO' || p.exchange === 'BFO') cur.fno = true;
        byUser.set(p.userId, cur);
      }
      let notified = 0;
      for (const [userId, flags] of byUser) {
        await this.notifications
          .create(userId, {
            kind: 'reminder',
            title: opts.sessionName
              ? `${opts.sessionName} ends soon`
              : 'Market closing soon',
            body: reminderBody({ ...opts, ...flags }),
          })
          .catch((err: unknown) =>
            this.logger.warn(
              `close reminder failed for ${userId}: ${(err as Error).message}`,
            ),
          );
        notified += 1;
      }
      this.logger.log(`Market-close reminders sent: ${notified}`);
      return { notified };
    } finally {
      this.running = false;
    }
  }
}
