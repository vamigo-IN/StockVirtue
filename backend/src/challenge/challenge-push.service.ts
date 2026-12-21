import { Injectable, Logger } from '@nestjs/common';
import { ChallengeStatus } from '@prisma/client';
import type { Message } from 'firebase-admin/messaging';
import { istDate } from '../common/market-calendar';
import { FEATURE_DAILY_CHALLENGE } from '../feature-flags/feature-flags.service';
import { FirebaseAdminService } from '../firebase/firebase-admin.service';
import { HolidaysService } from '../market/holidays.service';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { PrismaService } from '../prisma/prisma.service';
import { CHALLENGE_CHANNEL_ID, CHALLENGE_KIND } from './challenge-jobs';
import {
  nextQuestion,
  type PushText,
  questionDay,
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
 * the morning reminder, to people who play and haven't answered today's
 * question yet, and the result, to those who answered. Pushes only, nothing
 * in the inbox: the challenge screen holds it all, and a reminder is stale
 * within the hour. Both stop with the switch on that screen.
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

  /** "Answer by 9:15 AM to keep your 6-day streak going." */
  async remind(progress: Progress, now = Date.now()): Promise<PushReport> {
    const today = istDate(now);
    const day = questionDay(this.holidays.calendar(), today);
    if (!day) return none('not a trading day');
    if (now > day.opens - LAST_CALL_MS) return none('too late');
    const off = await this.prisma.featureFlag.findUnique({
      where: { key: FEATURE_DAILY_CHALLENGE },
    });
    if (off && !off.enabled) return none('switched off');
    const row = await this.prisma.challengeDay.findUnique({
      where: { day: dateOf(today) },
    });
    if (row?.status !== ChallengeStatus.OPEN) return none('no question today');
    const past = await this.prisma.challengeDay.findMany({
      where: {
        day: { lt: dateOf(today) },
        status: { not: ChallengeStatus.CANCELLED },
      },
      orderBy: { day: 'desc' },
      take: PLAYING_DAYS,
      select: { day: true },
    });
    const since = past.at(-1)?.day;
    if (!since) return none('the first question');
    const lastLocked = ymdOf(past[0].day);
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
           AND p."lastDay" < ${dateOf(today)}::date
           AND EXISTS (SELECT 1 FROM device_tokens t WHERE t."userId" = p."userId")
           AND p."userId" > ${after}
         ORDER BY p."userId"
         LIMIT ${PEOPLE}`,
      (p) => reminderText(day.opens, runNow(runOf(p), lastLocked)),
      // A phone that was off gets it only while it still helps.
      () => day.opens - Date.now(),
    );
  }

  /** "You were right: Nifty 50 closed higher" */
  async results(
    ymd: string,
    progress: Progress,
    now = Date.now(),
  ): Promise<PushReport> {
    const row = await this.prisma.challengeDay.findUnique({
      where: { day: dateOf(ymd) },
    });
    const { closeP, previousCloseP } = row ?? {};
    if (
      row?.status !== ChallengeStatus.SETTLED ||
      closeP == null ||
      previousCloseP == null
    ) {
      return none('not settled');
    }
    if (istDate(now) !== ymd) return none('too late');
    const next = nextQuestion(this.holidays.calendar(), now);
    return this.rounds(
      progress,
      (after) => this.prisma.$queryRaw<(Person & { correct: boolean })[]>`
        SELECT a."userId", a.correct, p.streak, p."lastDay"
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
          closeP,
          previousCloseP,
          correct: p.correct,
          streak: runNow(runOf(p), ymd),
          next: next && now >= next.from ? next.day : null,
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
