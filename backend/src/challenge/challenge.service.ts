import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  ChallengeChoice,
  type ChallengeDay,
  ChallengeStatus,
} from '@prisma/client';
import { AchievementsService } from '../achievements/achievements.service';
import { istDate, isValidYmd } from '../common/market-calendar';
import {
  FEATURE_DAILY_CHALLENGE,
  FeatureFlagsService,
} from '../feature-flags/feature-flags.service';
import { HolidaysService } from '../market/holidays.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  clockIst,
  type DayMark,
  dayLabel,
  dayMark,
  dayName,
  monthRange,
  nextQuestion,
  nextStreakBadge,
  type Question,
  questionDay,
  ranked,
  runAfter,
  runNow,
  settleTimes,
  STREAK_BADGES,
} from './challenge-rules';

/** Question days shown in a person's strip, the open one included. */
const STRIP = 7;
/** People shown on the month's board. */
const BOARD_TOP = 50;
/** Days on the admin console's page. */
const ADMIN_DAYS = 30;
/** How everyone answered is shown from this many answers on. */
const SPLIT_FROM = 10;

const DAYS_KEPT_MS = 20_000;
const SPLIT_KEPT_MS = 30_000;
/** A month's board changes when a day is settled (which clears it) and when someone closes their account. */
const BOARD_KEPT_MS = 5 * 60_000;

export interface Split {
  higher: number;
  lower: number;
}

export interface ChallengeView {
  /** False while the owner has it switched off: the app shows nothing. */
  enabled: boolean;
  now: string;
  /** The next question, and the caller's answer to it. */
  question: {
    day: string;
    opensAt: string;
    locksAt: string;
    open: boolean;
    answer: ChallengeChoice | null;
    split: Split | null;
  } | null;
  /** The last question that locked. */
  latest: {
    day: string;
    state: 'waiting' | 'settled' | 'cancelled';
    answer: ChallengeChoice | null;
    correct: boolean | null;
    /** Null until settled; LEVEL: every answer was right. */
    result: ChallengeChoice | 'LEVEL' | null;
    close: number | null;
    previousClose: number | null;
    split: Split | null;
    /** When the result is first looked for. */
    resultFrom: string | null;
  } | null;
  streak: {
    current: number;
    best: number;
    nextBadge: { days: number; name: string } | null;
  };
  /** The last question days, oldest first. */
  recent: { day: string; mark: DayMark }[];
  month: {
    month: string;
    right: number;
    answered: number;
    rank: number | null;
    players: number;
  };
  /** The morning reminder and the result, pushed to their phones. */
  notify: boolean;
}

export interface BoardRow {
  rank: number;
  name: string | null;
  /** The rank chip every other board shows (achievements). */
  badgeTag: string;
  right: number;
  answered: number;
}

export interface BoardView {
  month: string;
  players: number;
  top: (BoardRow & { me: boolean })[];
  /** The caller, when they have a settled answer this month. */
  me: BoardRow | null;
}

/** The admin console's page: the last days, and who plays. */
export interface ChallengeAdminView {
  on: boolean;
  days: {
    day: string;
    status: ChallengeStatus;
    locked: boolean;
    closeP: number | null;
    previousCloseP: number | null;
    result: ChallengeChoice | null;
    decidedBy: string | null;
    higher: number;
    lower: number;
    right: number;
  }[];
  /** People with a streak still running, and those with the pushes off. */
  streaks: number;
  muted: number;
  board: BoardView;
}

interface Month {
  at: number;
  rows: { userId: string; right: number; answered: number; rank: number }[];
  top: (BoardRow & { userId: string })[];
}

/** What people see of a row: never whose account it is. */
const boardRow = (r: BoardRow): BoardRow => ({
  rank: r.rank,
  name: r.name,
  badgeTag: r.badgeTag,
  right: r.right,
  answered: r.answered,
});

export const dateOf = (ymd: string): Date => new Date(`${ymd}T00:00:00.000Z`);
export const ymdOf = (d: Date): string => d.toISOString().slice(0, 10);

const CLOSED_MESSAGE = 'The daily challenge is off just now.';

/**
 * The daily challenge for people (owner, 18 Dec 2026): the question, their
 * answer, their run of days and the month's board. The question opens and is
 * settled by ChallengeSettlerService; reminders and results are pushed by
 * the worker (challenge-push.service.ts). The rules are in challenge-rules.ts.
 */
@Injectable()
export class ChallengeService {
  private readonly logger = new Logger(ChallengeService.name);
  private days: { at: number; rows: ChallengeDay[] } | null = null;
  private readonly splits = new Map<string, { at: number; split: Split }>();
  private readonly months = new Map<string, Month>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly holidays: HolidaysService,
    private readonly flags: FeatureFlagsService,
    private readonly achievements: AchievementsService,
  ) {}

  on(): boolean {
    return this.flags.isEnabled(FEATURE_DAILY_CHALLENGE, true);
  }

  /** The next question when it's taking answers now, made if it isn't yet. */
  async openQuestion(now = Date.now()): Promise<Question | null> {
    const q = nextQuestion(this.holidays.calendar(), now);
    if (!q || now < q.from) return null;
    const day = dateOf(q.day);
    const row = await this.prisma.challengeDay.findUnique({ where: { day } });
    if (!row) {
      await this.prisma.challengeDay.createMany({
        data: [{ day, locksAt: new Date(q.opens) }],
        skipDuplicates: true,
      });
      this.changed();
      this.logger.log(`The question for ${q.day} is open`);
      return q;
    }
    if (row.status === ChallengeStatus.CANCELLED) {
      // Called off by an admin: no question. By the calendar, which now says
      // the market trades after all: open again.
      if (row.decidedBy !== null) return null;
      await this.prisma.challengeDay.update({
        where: { day },
        data: { status: ChallengeStatus.OPEN, locksAt: new Date(q.opens) },
      });
      this.changed();
      return q;
    }
    if (row.status !== ChallengeStatus.OPEN) return null;
    if (row.locksAt.getTime() !== q.opens) {
      await this.prisma.challengeDay.update({
        where: { day },
        data: { locksAt: new Date(q.opens) },
      });
      this.changed();
    }
    return q;
  }

  /** Drops what is kept in memory (a day opened, was settled or called off). */
  changed(): void {
    this.days = null;
    this.splits.clear();
    this.months.clear();
  }

  async view(userId: string, now = Date.now()): Promise<ChallengeView> {
    const month = istDate(now).slice(0, 7);
    const cal = this.holidays.calendar();
    const enabled = this.on();
    const next = enabled ? nextQuestion(cal, now) : null;
    const rows = await this.recentDays(now);
    const oldest = rows.at(-1)?.day;
    const [player, answers, board] = await Promise.all([
      this.prisma.challengePlayer.findUnique({ where: { userId } }),
      oldest
        ? this.prisma.challengeAnswer.findMany({
            where: { userId, day: { gte: oldest } },
            select: { day: true, choice: true, correct: true },
          })
        : [],
      this.month(month, now),
    ]);
    const answerOn = new Map(answers.map((a) => [ymdOf(a.day), a]));
    const locked = rows.filter((r) => r.locksAt.getTime() <= now);
    const last = locked[0];
    const counted = locked.find((r) => r.status !== ChallengeStatus.CANCELLED);
    const run = player && {
      streak: player.streak,
      bestStreak: player.bestStreak,
      lastDay: player.lastDay && ymdOf(player.lastDay),
    };
    const best = run?.bestStreak ?? 0;
    const badge = nextStreakBadge(best);
    const mine = board.rows.find((r) => r.userId === userId);

    // The question: none on a day an admin called off.
    const asked = next && rows.find((r) => ymdOf(r.day) === next.day);
    const question =
      next && asked?.status !== ChallengeStatus.CANCELLED ? next : null;
    const open = question !== null && now >= question.from;
    const toQuestion = question ? (answerOn.get(question.day) ?? null) : null;

    return {
      enabled,
      now: new Date(now).toISOString(),
      question: question && {
        day: question.day,
        opensAt: new Date(question.from).toISOString(),
        locksAt: new Date(question.opens).toISOString(),
        open,
        answer: toQuestion?.choice ?? null,
        // Only once they've answered: it shouldn't answer for them.
        split: toQuestion ? await this.split(question.day, now) : null,
      },
      latest: last ? await this.latest(last, answerOn, now) : null,
      streak: {
        current: runNow(run, counted ? ymdOf(counted.day) : null),
        best,
        nextBadge: badge && { days: badge.days, name: badge.name },
      },
      recent: rows
        .slice(0, STRIP)
        .map((r) => ({
          day: ymdOf(r.day),
          mark: dayMark(
            r.status,
            r.locksAt.getTime() <= now,
            answerOn.get(ymdOf(r.day)) ?? null,
          ),
        }))
        .reverse(),
      month: {
        month,
        right: mine?.right ?? 0,
        answered: mine?.answered ?? 0,
        rank: mine?.rank ?? null,
        players: board.rows.length,
      },
      notify: player?.notify ?? true,
    };
  }

  private async latest(
    row: ChallengeDay,
    answerOn: Map<string, { choice: ChallengeChoice; correct: boolean | null }>,
    now: number,
  ): Promise<ChallengeView['latest']> {
    const day = ymdOf(row.day);
    const mine = answerOn.get(day);
    const settled = row.status === ChallengeStatus.SETTLED;
    const plan = questionDay(this.holidays.calendar(), day);
    return {
      day,
      state: settled
        ? 'settled'
        : row.status === ChallengeStatus.CANCELLED
          ? 'cancelled'
          : 'waiting',
      answer: mine?.choice ?? null,
      correct: mine?.correct ?? null,
      result: settled ? (row.result ?? 'LEVEL') : null,
      close: settled && row.closeP !== null ? row.closeP / 100 : null,
      previousClose:
        settled && row.previousCloseP !== null
          ? row.previousCloseP / 100
          : null,
      split:
        row.status === ChallengeStatus.CANCELLED
          ? null
          : await this.split(day, now),
      resultFrom: plan && new Date(settleTimes(plan).from).toISOString(),
    };
  }

  /** Saves an answer; it can change until the market opens. */
  async answer(
    userId: string,
    day: string,
    choice: ChallengeChoice,
    now = Date.now(),
  ): Promise<ChallengeView> {
    if (!this.on()) throw new ConflictException(CLOSED_MESSAGE);
    if (!isValidYmd(day)) throw new BadRequestException('No such day.');
    const open = await this.openQuestion(now);
    if (!open || open.day !== day) {
      throw new ConflictException(this.whyNot(day, now));
    }
    const before = await this.prisma.challengeDay.findFirst({
      where: {
        day: { lt: dateOf(day) },
        status: { not: ChallengeStatus.CANCELLED },
      },
      orderBy: { day: 'desc' },
      select: { day: true },
    });
    const streak = await this.prisma.$transaction(async (tx) => {
      const key = { userId, day: dateOf(day) };
      const { count } = await tx.challengeAnswer.createMany({
        data: [{ ...key, choice }],
        skipDuplicates: true,
      });
      if (count === 0) {
        // A changed mind: the run has counted this day already.
        await tx.challengeAnswer.update({
          where: { userId_day: key },
          data: { choice },
        });
        return null;
      }
      const had = await tx.challengePlayer.findUnique({ where: { userId } });
      const run = runAfter(
        had && {
          streak: had.streak,
          bestStreak: had.bestStreak,
          lastDay: had.lastDay && ymdOf(had.lastDay),
        },
        day,
        before && ymdOf(before.day),
      );
      const data = {
        streak: run.streak,
        bestStreak: run.bestStreak,
        lastDay: run.lastDay && dateOf(run.lastDay),
      };
      await tx.challengePlayer.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      });
      return run.streak;
    });
    this.splits.delete(day);
    if (streak !== null && STREAK_BADGES.some((b) => b.days === streak)) {
      // The badge, with its own notification. Opening the badges screen
      // catches up if this fails.
      void this.achievements.evaluate(userId).catch((err: unknown) => {
        this.logger.warn(
          `Streak badge check failed for ${userId}: ${(err as Error).message}`,
        );
      });
    }
    return this.view(userId, now);
  }

  /** Why `day` takes no answer now, in words for the person. */
  private whyNot(day: string, now: number): string {
    const cal = this.holidays.calendar();
    const asked = questionDay(cal, day);
    if (asked && now >= asked.opens) {
      return `Answers for ${dayLabel(day)} closed at ${clockIst(asked.opens)}, when the market opened.`;
    }
    const next = nextQuestion(cal, now);
    if (next?.day === day && now < next.from) {
      return `The question for ${dayLabel(day)} opens at ${clockIst(next.from)}.`;
    }
    return `There’s no question for ${dayLabel(day)}${next ? `. The next one is for ${dayName(next.day)}` : ''}.`;
  }

  /** Turns the morning reminder and the result push on or off. */
  async setNotify(userId: string, notify: boolean): Promise<ChallengeView> {
    await this.prisma.challengePlayer.upsert({
      where: { userId },
      create: { userId, notify },
      update: { notify },
    });
    return this.view(userId);
  }

  async board(
    userId: string,
    month: string,
    now = Date.now(),
  ): Promise<BoardView> {
    const board = await this.month(month, now);
    const listed = board.top.find((r) => r.userId === userId);
    const mine = board.rows.find((r) => r.userId === userId);
    let me: BoardRow | null = null;
    if (listed) {
      me = boardRow(listed);
    } else if (mine) {
      const [user, tags] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: userId },
          select: { displayName: true },
        }),
        this.achievements.badgeTagsFor([userId]),
      ]);
      me = {
        rank: mine.rank,
        name: user?.displayName ?? null,
        badgeTag: tags.get(userId) ?? 'Rookie',
        right: mine.right,
        answered: mine.answered,
      };
    }
    return {
      month,
      players: board.rows.length,
      top: board.top.map((r) => ({ ...boardRow(r), me: r.userId === userId })),
      me,
    };
  }

  async adminView(now = Date.now()): Promise<ChallengeAdminView> {
    const rows = await this.prisma.challengeDay.findMany({
      orderBy: { day: 'desc' },
      take: ADMIN_DAYS,
    });
    const running = rows.find(
      (r) =>
        r.status !== ChallengeStatus.CANCELLED && r.locksAt.getTime() <= now,
    );
    const [counts, streaks, muted, board] = await Promise.all([
      this.prisma.challengeAnswer.groupBy({
        by: ['day', 'choice', 'correct'],
        where: { day: { in: rows.map((r) => r.day) } },
        _count: { _all: true },
      }),
      running
        ? this.prisma.challengePlayer.count({
            where: { lastDay: { gte: running.day } },
          })
        : 0,
      this.prisma.challengePlayer.count({ where: { notify: false } }),
      this.board('', istDate(now).slice(0, 7), now),
    ]);
    return {
      on: this.on(),
      days: rows.map((r) => {
        const own = counts.filter((c) => c.day.getTime() === r.day.getTime());
        const sum = (of: (c: (typeof own)[number]) => boolean) =>
          own.filter(of).reduce((s, c) => s + c._count._all, 0);
        return {
          day: ymdOf(r.day),
          status: r.status,
          locked: r.locksAt.getTime() <= now,
          closeP: r.closeP,
          previousCloseP: r.previousCloseP,
          result: r.result,
          decidedBy: r.decidedBy,
          higher: sum((c) => c.choice === ChallengeChoice.HIGHER),
          lower: sum((c) => c.choice === ChallengeChoice.LOWER),
          right: sum((c) => c.correct === true),
        };
      }),
      streaks,
      muted,
      board,
    };
  }

  /** The owner's switch. Off: no question, no pushes, nothing in the app. */
  async turn(on: boolean): Promise<void> {
    await this.flags.setEnabled(FEATURE_DAILY_CHALLENGE, on);
  }

  /** Everyone with a settled answer this month, most right answers first. */
  private async month(month: string, now: number): Promise<Month> {
    const kept = this.months.get(month);
    if (kept && now - kept.at < BOARD_KEPT_MS) return kept;
    const { from, to } = monthRange(month);
    const counts = await this.prisma.$queryRaw<
      {
        userId: string;
        name: string | null;
        right: number;
        answered: number;
      }[]
    >`
      SELECT a."userId", u."displayName" AS name,
             count(*) FILTER (WHERE a.correct)::int AS "right",
             count(*)::int AS answered
        FROM challenge_answers a
        JOIN users u ON u.id = a."userId"
       WHERE a.day >= ${dateOf(from)}::date AND a.day < ${dateOf(to)}::date
         AND a.correct IS NOT NULL
         AND u.status = 'ACTIVE' AND u."accountOfId" IS NULL
       GROUP BY a."userId", u."displayName"
       ORDER BY "right" DESC, answered ASC, a."userId"`;
    const rows = ranked(counts);
    const first = rows.slice(0, BOARD_TOP);
    const tags = await this.achievements.badgeTagsFor(
      first.map((r) => r.userId),
    );
    const board: Month = {
      at: now,
      rows: rows.map(({ userId, right, answered, rank }) => ({
        userId,
        right,
        answered,
        rank,
      })),
      top: first.map((r) => ({
        userId: r.userId,
        rank: r.rank,
        name: r.name,
        badgeTag: tags.get(r.userId) ?? 'Rookie',
        right: r.right,
        answered: r.answered,
      })),
    };
    // This month and the last one or two people look back at.
    if (this.months.size >= 6) this.months.clear();
    this.months.set(month, board);
    return board;
  }

  /** The newest question days first, the open one included. */
  private async recentDays(now: number): Promise<ChallengeDay[]> {
    const kept = this.days;
    if (kept && now - kept.at < DAYS_KEPT_MS) return kept.rows;
    const rows = await this.prisma.challengeDay.findMany({
      orderBy: { day: 'desc' },
      take: STRIP + 3,
    });
    this.days = { at: now, rows };
    return rows;
  }

  /** How everyone answered a day, or null while too few have. */
  private async split(day: string, now: number): Promise<Split | null> {
    let kept = this.splits.get(day);
    if (!kept || now - kept.at >= SPLIT_KEPT_MS) {
      const rows = await this.prisma.challengeAnswer.groupBy({
        by: ['choice'],
        where: { day: dateOf(day) },
        _count: { _all: true },
      });
      const of = (c: ChallengeChoice) =>
        rows.find((r) => r.choice === c)?._count._all ?? 0;
      kept = {
        at: now,
        split: {
          higher: of(ChallengeChoice.HIGHER),
          lower: of(ChallengeChoice.LOWER),
        },
      };
      if (this.splits.size > 20) this.splits.clear();
      this.splits.set(day, kept);
    }
    const { split } = kept;
    return split.higher + split.lower >= SPLIT_FROM ? split : null;
  }
}
