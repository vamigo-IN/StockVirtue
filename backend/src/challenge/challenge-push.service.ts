import { Injectable, Logger } from '@nestjs/common';
import { ChallengeStatus } from '@prisma/client';
import type { Message } from 'firebase-admin/messaging';
import { istDate } from '../common/market-calendar';
import { paiseToRupees } from '../common/money';
import { FEATURE_DAILY_CHALLENGE } from '../feature-flags/feature-flags.service';
import { FirebaseAdminService } from '../firebase/firebase-admin.service';
import { HolidaysService } from '../market/holidays.service';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { PrismaService } from '../prisma/prisma.service';
import { CHALLENGE_CHANNEL_ID, CHALLENGE_KIND } from './challenge-jobs';
import {
  currentCycle,
  optionLetter,
  pushesResult,
  type PushText,
  reminderText,
  resultText,
  runNow,
} from './challenge-rules';

/** People per round: small, as the server has one processor for everything. */
const PEOPLE = 200;
/** FCM takes at most this many messages in one call. */
const MESSAGES = 500;
/** People who answered within this many question days are still playing. */
const PLAYING_DAYS = 10;
/** No reminder goes out this near to the lock. */
const LAST_CALL_MS = 2 * 60_000;
/** A result is of no use the next morning. */
const RESULT_TTL_MS = 10 * 60 * 60_000;

const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

export interface PushReport {
  /** Why nothing was sent, when the job had no reason to run. */
  skipped?: string;
  people: number;
  delivered: number;
}

/** Remembers how far a send got, so a retry goes on from there. */
export interface Progress {
  after: string;
  save: (after: string) => Promise<unknown>;
}

interface Person {
  userId: string;
  streak: number;
  lastDay: Date | null;
}

const dateOf = (ymd: string): Date => new Date(`${ymd}T00:00:00.000Z`);
const ymdOf = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * The daily challenge's pushes, sent by the worker in rounds of 200 people:
 * the morning's last call, to people who play and haven't answered the
 * question closing at the market open, and the result once it is settled,
 * to those who answered. Pushes only, nothing in the inbox: the Quiz tab
 * holds it all, and a last call is stale within the hour. Both stop with
 * the switch in the Quiz tab.
 */
@Injectable()
export class ChallengePushService {
  private readonly logger = new Logger(ChallengePushService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly firebase: FirebaseAdminService,
    private readonly holidays: HolidaysService,
    private readonly gate: NoticeGateService,
  ) {}

  /** "Last call: the question closes at 9:15 AM" */
  async remind(progress: Progress, now = Date.now()): Promise<PushReport> {
    const c = currentCycle(this.holidays.calendar(), now);
    // Only on a morning when a question closes at the open.
    if (!c || istDate(c.locksAt) !== istDate(now)) {
      return none('no question closes today');
    }
    if (now > c.locksAt - LAST_CALL_MS) return none('too late');
    const off = await this.prisma.featureFlag.findUnique({
      where: { key: FEATURE_DAILY_CHALLENGE },
    });
    if (off && !off.enabled) return none('switched off');
    const row = await this.prisma.challengeDay.findUnique({
      where: { day: dateOf(c.day) },
    });
    if (row?.status !== ChallengeStatus.OPEN || row.prompt === null) {
      return none('no question open');
    }
    const past = await this.prisma.challengeDay.findMany({
      where: {
        day: { lt: dateOf(c.day) },
        status: { not: ChallengeStatus.CANCELLED },
      },
      orderBy: { day: 'desc' },
      take: PLAYING_DAYS,
      select: { day: true },
    });
    const since = past.at(-1)?.day;
    if (!since) return none('the first question');
    const lastLocked = ymdOf(past[0].day);
    const prompt = row.prompt;
    const bonus = paiseToRupees(row.bonusP ?? 0n);
    return this.rounds(
      progress,
      (after) => this.prisma.$queryRaw<Person[]>`
        SELECT p."userId", p.streak, p."lastDay"
          FROM challenge_players p
          JOIN users u ON u.id = p."userId"
         WHERE u.status = 'ACTIVE'
           ${this.gate.audienceClause()}
           AND p.notify
           AND p."lastDay" >= ${since}::date
           AND p."lastDay" < ${dateOf(c.day)}::date
           -- Answered a bank question: an app before 1.8 can't play it.
           AND EXISTS (SELECT 1 FROM challenge_answers a
                        WHERE a."userId" = p."userId" AND a.pick IS NOT NULL)
           AND EXISTS (SELECT 1 FROM device_tokens t WHERE t."userId" = p."userId")
           AND p."userId" > ${after}
         ORDER BY p."userId"
         LIMIT ${PEOPLE}`,
      (p) =>
        reminderText({
          prompt,
          locksAt: c.locksAt,
          streak: runNow(runOf(p), lastLocked),
          bonus,
        }),
      // A phone that was off gets it only while it still helps.
      () => c.locksAt - Date.now(),
    );
  }

  /** "Right answer! ₹5,000 is waiting for you" */
  async results(
    ymd: string,
    progress: Progress,
    now = Date.now(),
  ): Promise<PushReport> {
    const row = await this.prisma.challengeDay.findUnique({
      where: { day: dateOf(ymd) },
    });
    if (
      row?.status !== ChallengeStatus.SETTLED ||
      row.prompt === null ||
      row.answerIndex === null
    ) {
      return none('not settled');
    }
    if (!pushesResult(row.locksAt.getTime(), now)) return none('too late');
    const i = row.answerIndex;
    const right = `${optionLetter(i)}. ${row.options[i] ?? ''}`;
    const open = currentCycle(this.holidays.calendar(), now);
    const next = open && open.day !== ymd ? open.day : null;
    return this.rounds(
      progress,
      (after) => this.prisma.$queryRaw<
        (Person & { correct: boolean; bonusP: bigint | null })[]
      >`
        SELECT a."userId", a.correct, a."bonusP", p.streak, p."lastDay"
          FROM challenge_answers a
          JOIN challenge_players p ON p."userId" = a."userId"
          JOIN users u ON u.id = a."userId"
         WHERE a.day = ${dateOf(ymd)}::date AND a.correct IS NOT NULL
           AND u.status = 'ACTIVE'
           ${this.gate.audienceClause()}
           AND p.notify
           AND EXISTS (SELECT 1 FROM device_tokens t WHERE t."userId" = a."userId")
           AND a."userId" > ${after}
         ORDER BY a."userId"
         LIMIT ${PEOPLE}`,
      (p) =>
        resultText({
          day: ymd,
          correct: p.correct,
          right,
          earned:
            p.correct && p.bonusP !== null
              ? paiseToRupees(BigInt(p.bonusP))
              : 0,
          streak: runNow(runOf(p), ymd),
          next,
        }),
      () => RESULT_TTL_MS,
    );
  }

  /** Reads and sends a round at a time, from where the last try got to. */
  private async rounds<P extends Person>(
    progress: Progress,
    read: (after: string) => Promise<P[]>,
    text: (p: P) => PushText,
    ttl: () => number,
  ): Promise<PushReport> {
    const report: PushReport = { people: 0, delivered: 0 };
    let after = progress.after;
    for (;;) {
      const people = await read(after);
      const left = ttl();
      if (people.length === 0 || left <= 0) break;
      report.delivered += await this.send(people, text, left);
      report.people += people.length;
      after = people[people.length - 1].userId;
      await progress.save(after);
      if (people.length < PEOPLE) break;
    }
    return report;
  }

  private async send<P extends Person>(
    people: P[],
    text: (p: P) => PushText,
    ttl: number,
  ): Promise<number> {
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId: { in: people.map((p) => p.userId) } },
      select: { userId: true, token: true },
    });
    if (!this.firebase.configured) {
      this.logger.log(`[DEV-FCM] daily challenge to ${tokens.length} phone(s)`);
      return 0;
    }
    const of = new Map(people.map((p) => [p.userId, text(p)]));
    const messages = tokens.flatMap((t): Message[] => {
      const notification = of.get(t.userId);
      if (!notification) return [];
      return [
        {
          token: t.token,
          notification: { ...notification },
          data: { kind: CHALLENGE_KIND },
          android: {
            ttl,
            notification: {
              channelId: CHALLENGE_CHANNEL_ID,
              // The day's result takes the place of the morning's reminder.
              tag: CHALLENGE_KIND,
              icon: 'ic_stat_notify',
              color: '#22D38A',
            },
          },
          apns: { payload: { aps: { threadId: CHALLENGE_KIND } } },
        },
      ];
    });
    let delivered = 0;
    for (let i = 0; i < messages.length; i += MESSAGES) {
      const chunk = messages.slice(i, i + MESSAGES);
      const res = await this.firebase.messaging().sendEach(chunk);
      delivered += res.successCount;
      const dead = res.responses.flatMap((r, j) => {
        const { token } = chunk[j] as { token: string };
        return !r.success && DEAD_TOKEN_CODES.has(r.error?.code ?? '')
          ? [token]
          : [];
      });
      if (dead.length > 0) {
        await this.prisma.deviceToken.deleteMany({
          where: { token: { in: dead } },
        });
      }
    }
    return delivered;
  }
}

const none = (skipped: string): PushReport => ({
  skipped,
  people: 0,
  delivered: 0,
});

const runOf = (p: Person) => ({
  streak: p.streak,
  bestStreak: p.streak,
  lastDay: p.lastDay && ymdOf(p.lastDay),
});
