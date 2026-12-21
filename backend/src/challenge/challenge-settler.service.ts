import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ChallengeStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import {
  addDays,
  hhmm,
  istDate,
  istMinutes,
  type MarketCalendar,
} from '../common/market-calendar';
import { HolidaysService } from '../market/holidays.service';
import { parseFeedTime } from '../market-display/market-snapshot.service';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queue.module';
import { isBrokerUnavailable } from '../smartapi/smartapi.breaker';
import { SmartApiService } from '../smartapi/smartapi.service';
import { CHALLENGE_RESULTS_JOB } from './challenge-jobs';
import {
  type Closes,
  closesOf,
  dayLabel,
  type IndexQuote,
  pushesResult,
  type QuestionDay,
  questionDay,
  resultOf,
  settleTimes,
} from './challenge-rules';
import { ChallengeService, dateOf, ymdOf } from './challenge.service';

const EVERY_MS = 60_000;
const FIRST_MS = 15_000;
/** Between two looks for a close the broker couldn't give, or that isn't certain. */
const LOOK_AGAIN_MS = 5 * 60_000;
/** A close that never came: called off after this long, so nobody waits on. */
const GIVE_UP_MS = 7 * 24 * 60 * 60_000;

/** Nifty 50 at Angel One. */
const NIFTY = { exchange: 'NSE', token: '99926000' } as const;

const toP = (points: number) => Math.round(points * 100);

/**
 * Opens each trading day's question and settles it after the close, once a
 * minute, in the API process: only it talks to the broker. At most two
 * requests a day while all is well, one quote and one daily-candle read.
 * Sending the results is the worker's job.
 */
@Injectable()
export class ChallengeSettlerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChallengeSettlerService.name);
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private running = false;
  private lookAgainAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly holidays: HolidaysService,
    private readonly smartapi: SmartApiService,
    private readonly challenge: ChallengeService,
    @InjectQueue(QUEUES.challenge) private readonly queue: Queue,
  ) {}

  onModuleInit(): void {
    this.first = setTimeout(() => void this.tick(), FIRST_MS);
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    this.first.unref?.();
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  /** Never throws: it runs on a timer. */
  async tick(now = Date.now()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (this.challenge.on()) await this.challenge.openQuestion(now);
      await this.settleDue(now);
    } catch (err) {
      this.logger.warn(`Daily challenge: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async settleDue(now: number): Promise<void> {
    const cal = this.holidays.calendar();
    const open = await this.prisma.challengeDay.findMany({
      where: { status: ChallengeStatus.OPEN },
      orderBy: { day: 'asc' },
    });
    for (const row of open) {
      const ymd = ymdOf(row.day);
      const day = questionDay(cal, ymd);
      if (!day) {
        // A holiday declared after the question opened.
        await this.callOff(ymd, null);
        this.logger.log(`${ymd} isn’t a trading day after all: called off`);
        continue;
      }
      if (now < settleTimes(day).from || now < this.lookAgainAt) continue;
      const closes = await this.read(cal, day, now);
      if (closes) {
        await this.settle(ymd, closes, null, now);
        continue;
      }
      this.lookAgainAt = now + LOOK_AGAIN_MS;
      if (now - day.closes > GIVE_UP_MS) {
        await this.callOff(ymd, null);
        this.logger.warn(`No close for ${ymd} in a week: called off`);
      }
    }
  }

  // ─── Nifty’s close ────────────────────────────────────────────────

  private async read(
    cal: MarketCalendar,
    day: QuestionDay,
    now: number,
  ): Promise<Closes | null> {
    const [quote, candles] = await Promise.all([
      istDate(now) === day.day ? this.quote() : null,
      this.candles(day, now),
    ]);
    return closesOf(day, now, quote, candles);
  }

  private async quote(): Promise<IndexQuote | null> {
    const rows = await this.ask('quote', () =>
      this.smartapi.getMultiQuote(
        { [NIFTY.exchange]: [NIFTY.token] },
        'FULL',
        false,
      ),
    );
    const q = rows?.find((r) => r.symbolToken === NIFTY.token);
    return q
      ? {
          ltp: q.ltp,
          previousClose: q.close,
          at: parseFeedTime((q as { exchFeedTime?: unknown }).exchFeedTime),
        }
      : null;
  }

  private async candles(
    day: QuestionDay,
    now: number,
  ): Promise<{ day: string; close: number }[]> {
    const today = istDate(now);
    const rows = await this.ask('daily candles', () =>
      this.smartapi.getCandles({
        exchange: NIFTY.exchange,
        symboltoken: NIFTY.token,
        interval: 'ONE_DAY',
        fromdate: `${addDays(day.day, -20)} 00:00`,
        todate: `${today} ${hhmm(istMinutes(now))}`,
      }),
    );
    return (rows ?? [])
      .map(([at, , , , close]) => ({ day: at.slice(0, 10), close }))
      .filter((c) => c.close > 0)
      .sort((a, b) => a.day.localeCompare(b.day));
  }

  /** A broker answer, or null: the next look tries again. */
  private async ask<T>(what: string, run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (err) {
      if (!isBrokerUnavailable(err)) {
        this.logger.warn(
          `Daily challenge: Nifty’s ${what} failed: ${(err as Error).message}`,
        );
      }
      return null;
    }
  }

  // ─── Settling ─────────────────────────────────────────────────────

  /**
   * Marks the day's answers right or wrong. By itself (`by` null) it settles
   * an open day once; an admin can also correct a settled one.
   */
  private async settle(
    ymd: string,
    closes: Closes,
    by: string | null,
    now: number,
  ): Promise<void> {
    const day = dateOf(ymd);
    const closeP = toP(closes.close);
    const previousCloseP = toP(closes.previousClose);
    const result = resultOf(closeP, previousCloseP);
    const first = await this.prisma.$transaction(async (tx) => {
      const was = await tx.challengeDay.findUnique({ where: { day } });
      if (!was || (by === null && was.status !== ChallengeStatus.OPEN)) {
        return false;
      }
      await tx.challengeDay.update({
        where: { day },
        data: {
          status: ChallengeStatus.SETTLED,
          closeP,
          previousCloseP,
          result,
          settledAt: new Date(now),
          decidedBy: by,
        },
      });
      if (result === null) {
        await tx.challengeAnswer.updateMany({
          where: { day },
          data: { correct: true },
        });
      } else {
        await tx.challengeAnswer.updateMany({
          where: { day, choice: result },
          data: { correct: true },
        });
        await tx.challengeAnswer.updateMany({
          where: { day, choice: { not: result } },
          data: { correct: false },
        });
      }
      return was.status === ChallengeStatus.OPEN;
    });
    this.challenge.changed();
    this.logger.log(
      `Daily challenge ${ymd}: ${result ?? 'LEVEL'} (${closes.previousClose} → ${closes.close})${by ? `, set by ${by}` : ''}`,
    );
    // Once, on the day itself: never a result from yesterday.
    if (first && pushesResult(ymd, now)) void this.queueResults(ymd);
  }

  private async callOff(ymd: string, by: string | null): Promise<void> {
    const day = dateOf(ymd);
    await this.prisma.$transaction([
      this.prisma.challengeDay.update({
        where: { day },
        data: {
          status: ChallengeStatus.CANCELLED,
          closeP: null,
          previousCloseP: null,
          result: null,
          settledAt: null,
          decidedBy: by,
        },
      }),
      this.prisma.challengeAnswer.updateMany({
        where: { day },
        data: { correct: null },
      }),
    ]);
    this.challenge.changed();
  }

  private async queueResults(ymd: string): Promise<void> {
    try {
      await this.queue.add(
        CHALLENGE_RESULTS_JOB,
        { day: ymd },
        {
          // One send per day, however often a day is settled again.
          jobId: `results-${ymd}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: { age: 3 * 86_400 },
          removeOnFail: { age: 7 * 86_400 },
        },
      );
    } catch (err) {
      this.logger.warn(
        `The results of ${ymd} couldn’t be queued: ${(err as Error).message}`,
      );
    }
  }

  // ─── The admin console ────────────────────────────────────────────

  /** Sets a day's closes by hand: a late result, or a wrong one put right. */
  async setClose(
    ymd: string,
    closes: Closes,
    admin: string,
    now = Date.now(),
  ): Promise<void> {
    const row = await this.rowOf(ymd);
    if (row.locksAt.getTime() > now) {
      throw new ConflictException(
        `${dayLabel(ymd)} is still taking answers: it has no close yet.`,
      );
    }
    for (const v of [closes.close, closes.previousClose]) {
      if (!Number.isFinite(v) || v < 1_000 || v > 1_000_000) {
        throw new BadRequestException(
          'Enter both closes in index points, like 26012.35.',
        );
      }
    }
    const move = Math.abs(closes.close / closes.previousClose - 1);
    if (move > 0.25) {
      throw new BadRequestException(
        'Those two closes are more than 25% apart. Check them.',
      );
    }
    await this.settle(ymd, closes, admin, now);
  }

  /** Calls a day's question off: it counts for nothing and breaks no streak. */
  async cancel(ymd: string, admin: string): Promise<void> {
    await this.rowOf(ymd);
    await this.callOff(ymd, admin);
  }

  private async rowOf(ymd: string) {
    const row = await this.prisma.challengeDay.findUnique({
      where: { day: dateOf(ymd) },
    });
    if (!row) throw new BadRequestException('That day has no question.');
    return row;
  }
}
