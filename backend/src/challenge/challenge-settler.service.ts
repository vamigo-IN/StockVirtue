import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ChallengeStatus, Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { HolidaysService } from '../market/holidays.service';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queue.module';
import { CHALLENGE_RESULTS_JOB } from './challenge-jobs';
import { cycleOf, dayLabel, pushesResult } from './challenge-rules';
import {
  ChallengeService,
  dateOf,
  isBankDay,
  ymdOf,
} from './challenge.service';
import { rupeesToPaise } from '../common/money';

const EVERY_MS = 60_000;
const FIRST_MS = 15_000;

/** Who called off the Nifty days still open when the bank came in. */
const BANK_SWITCH = 'Question bank';

/**
 * Opens each trading day's question at the market open and settles the one
 * before it at the same moment (owner, 22 Dec 2026), once a minute, in the
 * API process. Settling marks every answer right or wrong and gives each
 * right one the day's bonus, to redeem from the challenge. Sending the
 * results is the worker's job.
 */
@Injectable()
export class ChallengeSettlerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChallengeSettlerService.name);
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly holidays: HolidaysService,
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
      // Settle first: the question locking now makes way for today's.
      await this.settleDue(now);
      if (this.challenge.on()) await this.challenge.openQuestion(now);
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
      if (!isBankDay(row)) {
        // A Nifty question from before the bank, never settled: it counts
        // for nothing (its own day's bank question replaces it when due).
        if (row.locksAt.getTime() <= now) {
          await this.callOff(ymd, BANK_SWITCH);
          this.logger.log(`The Nifty question of ${ymd} was called off`);
        }
        continue;
      }
      const c = cycleOf(cal, ymd);
      if (!c) {
        // A holiday declared after the question opened.
        await this.callOff(ymd, null);
        this.logger.log(`${ymd} isn’t a trading day after all: called off`);
        continue;
      }
      if (c.locksAt !== row.locksAt.getTime()) {
        // The next trading day moved (a holiday added or taken away).
        await this.prisma.challengeDay.update({
          where: { day: row.day },
          data: { locksAt: new Date(c.locksAt) },
        });
        this.challenge.changed();
      }
      if (now >= c.locksAt) await this.settle(ymd, null, now);
    }
  }

  // ─── Settling ─────────────────────────────────────────────────────

  /**
   * Marks the day's answers right or wrong, and gives each right one the
   * day's bonus. By itself (`by` null) it settles an open day once; an
   * admin's corrected answer marks a settled one again.
   */
  private async settle(
    ymd: string,
    by: string | null,
    now: number,
  ): Promise<void> {
    const day = dateOf(ymd);
    const bonus = await this.challenge.bonus(now);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const was = await tx.challengeDay.findUnique({ where: { day } });
      if (!was || !isBankDay(was) || was.answerIndex === null) return null;
      if (by === null && was.status !== ChallengeStatus.OPEN) return null;
      // An open day follows the admin's setting; a settled one keeps its own.
      const bonusP =
        was.status === ChallengeStatus.SETTLED && was.bonusP !== null
          ? was.bonusP
          : rupeesToPaise(bonus);
      await tx.challengeDay.update({
        where: { day },
        data: {
          status: ChallengeStatus.SETTLED,
          settledAt: was.settledAt ?? new Date(now),
          bonusP,
          ...(by ? { decidedBy: by } : {}),
        },
      });
      await mark(tx, day, was.answerIndex, bonusP);
      return {
        first: was.status === ChallengeStatus.OPEN,
        locksAt: was.locksAt.getTime(),
      };
    });
    if (!outcome) return;
    this.challenge.changed();
    this.logger.log(
      `Daily challenge ${ymd} settled${by ? ` again by ${by}` : ''}`,
    );
    // Once, soon after the lock: never a stale result.
    if (outcome.first && pushesResult(outcome.locksAt, now)) {
      void this.queueResults(ymd);
    }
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
      // Nothing earned; a bonus already redeemed stays paid.
      this.prisma.challengeAnswer.updateMany({
        where: { day, claimedAt: null },
        data: { correct: null, bonusP: null },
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

  /**
   * Corrects a day's right answer (the bank question's too). A settled day
   * is marked again: newly right answers earn the bonus, newly wrong ones
   * lose it unless it was redeemed already.
   */
  async setAnswer(
    ymd: string,
    answerIndex: number,
    admin: string,
    now = Date.now(),
  ): Promise<{ settled: boolean }> {
    const row = await this.rowOf(ymd);
    if (!isBankDay(row)) {
      throw new BadRequestException(
        'That day asked the Nifty question from before the question bank.',
      );
    }
    if (row.status === ChallengeStatus.CANCELLED) {
      throw new ConflictException('That day was called off.');
    }
    if (
      !Number.isInteger(answerIndex) ||
      answerIndex < 0 ||
      answerIndex >= row.options.length
    ) {
      throw new BadRequestException('Pick one of the answers.');
    }
    await this.prisma.challengeDay.update({
      where: { day: row.day },
      data: { answerIndex, decidedBy: admin.slice(0, 160) },
    });
    if (row.questionId) {
      // The bank's copy too, unless its answers were changed since.
      await this.prisma.challengeQuestion.updateMany({
        where: { id: row.questionId, options: { equals: row.options } },
        data: { answer: answerIndex },
      });
    }
    this.challenge.changed();
    if (row.status !== ChallengeStatus.SETTLED) return { settled: false };
    await this.settle(ymd, admin.slice(0, 160), now);
    return { settled: true };
  }

  /** Calls a day's question off: it counts for nothing and breaks no streak. */
  async cancel(ymd: string, admin: string): Promise<void> {
    await this.rowOf(ymd);
    await this.callOff(ymd, admin.slice(0, 160));
  }

  private async rowOf(ymd: string) {
    const row = await this.prisma.challengeDay.findUnique({
      where: { day: dateOf(ymd) },
    });
    if (!row) {
      throw new BadRequestException(`${dayLabel(ymd)} has no question.`);
    }
    return row;
  }
}

/**
 * Marks one day's answers against `answer`. Answers not yet redeemed earn
 * `bonusP` when right and nothing when wrong; a redeemed bonus stays paid,
 * but its answer counts on the board as it now stands.
 */
async function mark(
  tx: Prisma.TransactionClient,
  day: Date,
  answer: number,
  bonusP: bigint,
): Promise<void> {
  const earn = bonusP > 0n ? bonusP : null;
  await tx.challengeAnswer.updateMany({
    where: { day, claimedAt: null, pick: answer },
    data: { correct: true, bonusP: earn },
  });
  await tx.challengeAnswer.updateMany({
    where: { day, claimedAt: null, pick: { not: answer } },
    data: { correct: false, bonusP: null },
  });
  await tx.challengeAnswer.updateMany({
    where: { day, claimedAt: { not: null }, pick: answer },
    data: { correct: true },
  });
  await tx.challengeAnswer.updateMany({
    where: { day, claimedAt: { not: null }, pick: { not: answer } },
    data: { correct: false },
  });
  // An answer cleared by an edit (no option picked): not marked.
  await tx.challengeAnswer.updateMany({
    where: { day, claimedAt: null, pick: null },
    data: { correct: null, bonusP: null },
  });
}
