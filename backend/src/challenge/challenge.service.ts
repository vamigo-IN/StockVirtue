import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import {
  type ChallengeChoice,
  type ChallengeDay,
  type ChallengeQuestion,
  ChallengeStatus,
  type RewardedAdTicket,
  WalletCreditKind,
} from '@prisma/client';
import { AchievementsService } from '../achievements/achievements.service';
import { type RewardVerify, rewardNeedsAd } from '../app-ads/app-ads.config';
import { AppAdsService } from '../app-ads/app-ads.service';
import { RewardedTicketsService } from '../app-ads/rewarded-tickets.service';
import { istDate, isValidYmd } from '../common/market-calendar';
import { paiseToRupees, rupeesToPaise } from '../common/money';
import {
  FEATURE_DAILY_CHALLENGE,
  FeatureFlagsService,
} from '../feature-flags/feature-flags.service';
import { HolidaysService } from '../market/holidays.service';
import { STARTING_BALANCE_P } from '../pnl/pnl.math';
import { PrismaService } from '../prisma/prisma.service';
import {
  checkQuestion,
  currentCycle,
  type Cycle,
  cycleOf,
  type DayMark,
  dayMark,
  dayName,
  DEFAULT_BONUS,
  MAX_BONUS,
  monthRange,
  NIFTY_OPTIONS,
  NIFTY_PROMPT,
  nextStreakBadge,
  niftyPick,
  pickQuestion,
  type QuestionInput,
  questionDay,
  ranked,
  runAfter,
  runNow,
  STREAK_BADGES,
  whenIst,
} from './challenge-rules';

/** Question days shown in a person's strip, the open one included. */
const STRIP = 7;
/** People shown on the month's board. */
const BOARD_TOP = 50;
/** Days on the admin console's page. */
const ADMIN_DAYS = 30;
/** How many got a day right is shown from this many answers on. */
const COUNTS_FROM = 10;

const DAYS_KEPT_MS = 20_000;
const COUNTS_KEPT_MS = 30_000;
const SETTINGS_KEPT_MS = 30_000;
/** A month's board changes when a day is settled (which clears it) and when someone closes their account. */
const BOARD_KEPT_MS = 5 * 60_000;

/** The admin's settings for the challenge, in site_config. */
const SETTINGS_KEY = 'challenge.settings';
/** The one reward key of every challenge ad ticket: an ad redeems all that waits. */
export const CHALLENGE_REWARD_KEY = 'challenge:bonus';

export interface WalletView {
  /** Rupees waiting to be redeemed, and how many right answers they are for. */
  waiting: number;
  days: number;
  /** Rupees redeemed so far. */
  redeemed: number;
  /** Redeeming needs a rewarded ad. */
  needsAd: boolean;
  verify: RewardVerify;
  /** No ad available: redeem anyway. */
  noAdFallback: boolean;
}

export interface ChallengeView {
  /** False while the owner has it switched off: the app shows nothing. */
  enabled: boolean;
  now: string;
  /** What a right answer earns now (rupees, 0: nothing). */
  bonus: number;
  /** The question taking answers, and the caller's pick. */
  question: {
    day: string;
    opensAt: string;
    locksAt: string;
    prompt: string;
    options: string[];
    pick: number | null;
    bonus: number;
    /** How many have answered, from a few on. */
    answers: number | null;
  } | null;
  /** The last question that locked. */
  latest: {
    day: string;
    state: 'waiting' | 'settled' | 'cancelled';
    prompt: string;
    options: string[];
    /** The right option; null until settled, or when every answer counted (a level Nifty day). */
    answer: number | null;
    pick: number | null;
    correct: boolean | null;
    explanation: string;
    /** Rupees this right answer earned. */
    earned: number;
    /** How many got it right, of how many answered (from a few on). */
    right: number | null;
    answered: number | null;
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
  /** The morning's last call and the result, pushed to their phones. */
  notify: boolean;
  wallet: WalletView;
}

export interface ClaimResult {
  /** pending: waiting for AdMob's callback (server-side verification). */
  state: 'claimed' | 'pending';
  /** Rupees paid (or waiting, while pending). */
  amount: number;
  /** The cash balance after paying, when this call paid it. */
  balance?: number;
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

export interface AdminQuestion {
  id: string;
  prompt: string;
  options: string[];
  answer: number;
  explanation: string;
  active: boolean;
  position: number;
  pinnedDay: string | null;
  askedOn: string | null;
}

/** The admin console's page. */
export interface ChallengeAdminView {
  on: boolean;
  bonus: number;
  /** The question taking answers now. */
  open: {
    day: string;
    locksAt: string;
    questionId: string | null;
    prompt: string;
    options: string[];
    answerIndex: number;
    explanation: string;
    /** Answers per option. */
    counts: number[];
  } | null;
  /** What the next trading day will ask, as things stand. */
  next: { day: string; question: AdminQuestion | null } | null;
  questions: AdminQuestion[];
  days: {
    day: string;
    status: ChallengeStatus;
    locked: boolean;
    /** False for a Nifty day from before the bank. */
    bank: boolean;
    prompt: string;
    options: string[];
    answerIndex: number | null;
    decidedBy: string | null;
    answers: number;
    right: number;
  }[];
  /** People with a streak still running, and those with the pushes off. */
  streaks: number;
  muted: number;
  wallet: { waiting: number; people: number; redeemed: number };
  board: BoardView;
}

interface Month {
  at: number;
  rows: { userId: string; right: number; answered: number; rank: number }[];
  top: (BoardRow & { userId: string })[];
}

interface Counts {
  answered: number;
  right: number;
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

/** A day asked from the bank (not a Nifty day from before it). */
export const isBankDay = (row: Pick<ChallengeDay, 'prompt'>): boolean =>
  row.prompt !== null;

const CLOSED_MESSAGE = 'The daily challenge is off just now.';

const adminQuestion = (q: ChallengeQuestion): AdminQuestion => ({
  id: q.id,
  prompt: q.prompt,
  options: q.options,
  answer: q.answer,
  explanation: q.explanation,
  active: q.active,
  position: q.position,
  pinnedDay: q.pinnedDay && ymdOf(q.pinnedDay),
  askedOn: q.askedOn && ymdOf(q.askedOn),
});

/** "26,012.35" for Nifty points × 100. */
const points = (p: number): string =>
  (p / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/**
 * The daily challenge for people (owner, 18 and 22 Dec 2026): the day's
 * question from the bank, their answer, their run of days, the month's board
 * and the bonus wallet (right answers wait there until redeemed after a
 * rewarded ad). Questions open and are settled by ChallengeSettlerService;
 * the last call and results are pushed by the worker
 * (challenge-push.service.ts). The rules are in challenge-rules.ts.
 */
@Injectable()
export class ChallengeService implements OnModuleInit {
  private readonly logger = new Logger(ChallengeService.name);
  private days: { at: number; rows: ChallengeDay[] } | null = null;
  private readonly counts = new Map<string, { at: number; counts: Counts }>();
  private readonly months = new Map<string, Month>();
  private settings: { at: number; bonus: number } | null = null;
  private emptyWarned = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly holidays: HolidaysService,
    private readonly flags: FeatureFlagsService,
    private readonly achievements: AchievementsService,
    private readonly ads: AppAdsService,
    private readonly tickets: RewardedTicketsService,
  ) {}

  onModuleInit(): void {
    // AdMob confirmed the ad (server-side verification): pay what waits.
    this.tickets.register('challenge_bonus', (t) => this.payTicket(t));
  }

  on(): boolean {
    return this.flags.isEnabled(FEATURE_DAILY_CHALLENGE, true);
  }

  // ─── The admin's bonus ────────────────────────────────────────────

  /** What a right answer earns, in rupees (₹5,000 unless set). */
  async bonus(now = Date.now()): Promise<number> {
    const kept = this.settings;
    if (kept && now - kept.at < SETTINGS_KEPT_MS) return kept.bonus;
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: SETTINGS_KEY },
    });
    const raw = (row?.value as { bonus?: unknown } | null)?.bonus;
    const bonus =
      typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
        ? Math.min(raw, MAX_BONUS)
        : DEFAULT_BONUS;
    this.settings = { at: now, bonus };
    return bonus;
  }

  /** Sets the bonus; the question still open earns it too. */
  async setBonus(rupees: number): Promise<void> {
    if (!Number.isInteger(rupees) || rupees < 0 || rupees > MAX_BONUS) {
      throw new BadRequestException(
        `Enter a whole number of rupees from 0 to ${MAX_BONUS.toLocaleString('en-IN')}.`,
      );
    }
    const value = { bonus: rupees };
    await this.prisma.siteConfig.upsert({
      where: { key: SETTINGS_KEY },
      create: { key: SETTINGS_KEY, value },
      update: { value, version: { increment: 1 } },
    });
    await this.prisma.challengeDay.updateMany({
      where: { status: ChallengeStatus.OPEN, prompt: { not: null } },
      data: { bonusP: rupeesToPaise(rupees) },
    });
    this.settings = null;
    this.changed();
  }

  // ─── Opening a day's question ─────────────────────────────────────

  /** The question taking answers now, made if it isn't yet. */
  async openQuestion(now = Date.now()): Promise<Cycle | null> {
    const c = currentCycle(this.holidays.calendar(), now);
    if (!c) return null;
    const day = dateOf(c.day);
    let row = await this.prisma.challengeDay.findUnique({ where: { day } });
    if (row && !isBankDay(row)) {
      // A Nifty day from before the bank. Settled, it stays as it was and
      // this day has no question; otherwise the bank's question takes its
      // place (its Nifty answers go with it).
      if (row.status === ChallengeStatus.SETTLED) return null;
      await this.prisma.challengeDay.delete({ where: { day } });
      this.logger.log(`The Nifty question of ${c.day} made way for the bank`);
      row = null;
    }
    if (!row) return (await this.create(c)) ? c : null;
    if (row.status === ChallengeStatus.CANCELLED) {
      // Called off by an admin: no question. By the calendar, which now says
      // the market trades after all: open again.
      if (row.decidedBy !== null) return null;
      await this.prisma.challengeDay.update({
        where: { day },
        data: { status: ChallengeStatus.OPEN, locksAt: new Date(c.locksAt) },
      });
      this.changed();
      return c;
    }
    if (row.status !== ChallengeStatus.OPEN) return null;
    if (row.locksAt.getTime() !== c.locksAt) {
      await this.prisma.challengeDay.update({
        where: { day },
        data: { locksAt: new Date(c.locksAt) },
      });
      this.changed();
    }
    return c;
  }

  /** Makes the day's row with its question; false when the bank is empty. */
  private async create(c: Cycle): Promise<boolean> {
    const q = await this.pickFor(c.day);
    if (!q) {
      if (this.emptyWarned !== c.day) {
        this.emptyWarned = c.day;
        this.logger.warn(
          `No question for ${c.day}: the bank has no active question`,
        );
      }
      return false;
    }
    const day = dateOf(c.day);
    const { count } = await this.prisma.challengeDay.createMany({
      data: [
        {
          day,
          locksAt: new Date(c.locksAt),
          questionId: q.id,
          prompt: q.prompt,
          options: q.options,
          answerIndex: q.answer,
          explanation: q.explanation,
          bonusP: rupeesToPaise(await this.bonus()),
        },
      ],
      skipDuplicates: true,
    });
    // Only the call that made the row marks its question asked.
    if (count === 1) {
      await this.prisma.challengeQuestion.update({
        where: { id: q.id },
        data: { askedOn: day },
      });
      this.logger.log(`The question for ${c.day} is open (${q.id})`);
    }
    this.changed();
    return true;
  }

  /** The bank question `day` would ask (pickQuestion). */
  async pickFor(day: string): Promise<ChallengeQuestion | null> {
    const rows = await this.prisma.challengeQuestion.findMany({
      where: { active: true },
    });
    const picked = pickQuestion(
      rows.map((r) => ({
        row: r,
        id: r.id,
        position: r.position,
        createdAt: r.createdAt,
        pinnedDay: r.pinnedDay && ymdOf(r.pinnedDay),
        askedOn: r.askedOn && ymdOf(r.askedOn),
      })),
      day,
    );
    return picked?.row ?? null;
  }

  /** Drops what is kept in memory (a day opened, was settled or changed). */
  changed(): void {
    this.days = null;
    this.counts.clear();
    this.months.clear();
  }

  // ─── What a person sees ───────────────────────────────────────────

  async view(userId: string, now = Date.now()): Promise<ChallengeView> {
    const enabled = this.on();
    const cal = this.holidays.calendar();
    const month = istDate(now).slice(0, 7);
    const cycle = enabled ? currentCycle(cal, now) : null;
    let rows = await this.recentDays(now);
    if (
      cycle &&
      !rows.some(
        (r) =>
          ymdOf(r.day) === cycle.day &&
          isBankDay(r) &&
          r.status !== ChallengeStatus.CANCELLED,
      )
    ) {
      // Not made yet (the settler looks once a minute): make it now.
      if (await this.openQuestion(now)) rows = await this.recentDays(now);
    }
    const oldest = rows.at(-1)?.day;
    const [player, answers, board, wallet, bonus] = await Promise.all([
      this.prisma.challengePlayer.findUnique({ where: { userId } }),
      oldest
        ? this.prisma.challengeAnswer.findMany({
            where: { userId, day: { gte: oldest } },
            select: {
              day: true,
              choice: true,
              pick: true,
              correct: true,
              bonusP: true,
            },
          })
        : [],
      this.month(month, now),
      this.wallet(userId),
      this.bonus(now),
    ]);
    const answerOn = new Map(answers.map((a) => [ymdOf(a.day), a]));
    const locked = rows.filter((r) => r.locksAt.getTime() <= now);
    const counted = locked.find((r) => r.status !== ChallengeStatus.CANCELLED);
    const run = player && {
      streak: player.streak,
      bestStreak: player.bestStreak,
      lastDay: player.lastDay && ymdOf(player.lastDay),
    };
    const best = run?.bestStreak ?? 0;
    const badge = nextStreakBadge(best);
    const mine = board.rows.find((r) => r.userId === userId);

    const openRow = cycle
      ? rows.find(
          (r) =>
            ymdOf(r.day) === cycle.day &&
            r.status === ChallengeStatus.OPEN &&
            isBankDay(r) &&
            r.locksAt.getTime() > now,
        )
      : undefined;
    const last = locked[0];
    return {
      enabled,
      now: new Date(now).toISOString(),
      bonus,
      question:
        cycle && openRow
          ? {
              day: cycle.day,
              opensAt: new Date(cycle.opensAt).toISOString(),
              locksAt: openRow.locksAt.toISOString(),
              prompt: openRow.prompt ?? '',
              options: openRow.options,
              pick: answerOn.get(cycle.day)?.pick ?? null,
              bonus: paiseToRupees(openRow.bonusP ?? 0n),
              answers: await this.answered(cycle.day, now),
            }
          : null,
      latest: last
        ? await this.latest(last, answerOn.get(ymdOf(last.day)) ?? null, now)
        : null,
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
      wallet,
    };
  }

  private async latest(
    row: ChallengeDay,
    mine: {
      choice: ChallengeChoice | null;
      pick: number | null;
      correct: boolean | null;
      bonusP: bigint | null;
    } | null,
    now: number,
  ): Promise<ChallengeView['latest']> {
    const day = ymdOf(row.day);
    const settled = row.status === ChallengeStatus.SETTLED;
    const state = settled
      ? 'settled'
      : row.status === ChallengeStatus.CANCELLED
        ? 'cancelled'
        : 'waiting';
    const counts =
      row.status === ChallengeStatus.CANCELLED
        ? null
        : await this.dayCounts(day, now);
    const shown = counts && counts.answered >= COUNTS_FROM ? counts : null;
    const earned =
      mine?.correct && mine.bonusP ? paiseToRupees(mine.bonusP) : 0;
    if (isBankDay(row)) {
      return {
        day,
        state,
        prompt: row.prompt ?? '',
        options: row.options,
        answer: settled ? row.answerIndex : null,
        pick: mine?.pick ?? null,
        correct: mine?.correct ?? null,
        explanation: settled ? (row.explanation ?? '') : '',
        earned,
        right: settled && shown ? shown.right : null,
        answered: shown ? shown.answered : null,
      };
    }
    // A Nifty day from before the bank.
    const how =
      row.result === null
        ? 'level'
        : row.result === 'HIGHER'
          ? 'higher'
          : 'lower';
    return {
      day,
      state,
      prompt: NIFTY_PROMPT,
      options: NIFTY_OPTIONS,
      answer: settled ? niftyPick(row.result) : null,
      pick: niftyPick(mine?.choice ?? null),
      correct: mine?.correct ?? null,
      explanation:
        settled && row.closeP !== null
          ? `Nifty 50 closed ${how} at ${points(row.closeP)}.`
          : '',
      earned,
      right: settled && shown ? shown.right : null,
      answered: shown ? shown.answered : null,
    };
  }

  /** Saves an answer; it can change until the question locks. */
  async answer(
    userId: string,
    day: string,
    pick: number,
    now = Date.now(),
  ): Promise<ChallengeView> {
    if (!this.on()) throw new ConflictException(CLOSED_MESSAGE);
    if (!isValidYmd(day)) throw new BadRequestException('No such day.');
    const open = await this.openQuestion(now);
    const row =
      open?.day === day
        ? await this.prisma.challengeDay.findUnique({
            where: { day: dateOf(day) },
          })
        : null;
    if (
      !open ||
      !row ||
      row.status !== ChallengeStatus.OPEN ||
      !isBankDay(row) ||
      row.locksAt.getTime() <= now
    ) {
      throw new ConflictException(this.whyNot(day, now));
    }
    if (!Number.isInteger(pick) || pick < 0 || pick >= row.options.length) {
      throw new BadRequestException('Pick one of the answers.');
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
        data: [{ ...key, pick }],
        skipDuplicates: true,
      });
      if (count === 0) {
        // A changed mind: the run has counted this day already.
        await tx.challengeAnswer.update({
          where: { userId_day: key },
          data: { pick },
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
    this.counts.delete(day);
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
    const c = cycleOf(cal, day);
    if (c && now >= c.locksAt) {
      return `Answers for ${dayName(day)}’s question closed at ${whenIst(c.locksAt, istDate(now))}, when the market opened.`;
    }
    const open = currentCycle(cal, now);
    return open && open.day !== day
      ? `That question isn’t open. ${dayName(open.day)}’s question is.`
      : 'There’s no question to answer just now. Pull down to refresh.';
  }

  /** Turns the morning's last call and the result push on or off. */
  async setNotify(userId: string, notify: boolean): Promise<void> {
    await this.prisma.challengePlayer.upsert({
      where: { userId },
      create: { userId, notify },
      update: { notify },
    });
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

  // ─── The bonus wallet ─────────────────────────────────────────────

  async wallet(userId: string): Promise<WalletView> {
    const [s, waiting, redeemed] = await Promise.all([
      this.ads.settings(),
      this.prisma.challengeAnswer.aggregate({
        where: {
          userId,
          correct: true,
          claimedAt: null,
          bonusP: { gt: 0n },
        },
        _sum: { bonusP: true },
        _count: { _all: true },
      }),
      this.prisma.challengeAnswer.aggregate({
        where: { userId, claimedAt: { not: null } },
        _sum: { bonusP: true },
      }),
    ]);
    return {
      waiting: paiseToRupees(waiting._sum.bonusP ?? 0n),
      days: waiting._count._all,
      redeemed: paiseToRupees(redeemed._sum.bonusP ?? 0n),
      needsAd: rewardNeedsAd(s),
      verify: s.rewards.verify,
      noAdFallback: s.rewards.noAdFallback,
    };
  }

  /** A ticket for the rewarded ad that redeems everything waiting. */
  async bonusTicket(
    userId: string,
  ): Promise<{ ticket: string; expiresAt: Date; verify: RewardVerify }> {
    const [s, w] = await Promise.all([
      this.ads.settings(),
      this.wallet(userId),
    ]);
    if (w.days === 0) {
      throw new BadRequestException('There’s no bonus to redeem yet.');
    }
    if (!rewardNeedsAd(s)) {
      throw new BadRequestException(
        'This bonus doesn’t need an ad. Redeem it directly.',
      );
    }
    const t = await this.tickets.issue(
      userId,
      'challenge_bonus',
      CHALLENGE_REWARD_KEY,
    );
    return {
      ticket: t.ticket,
      expiresAt: t.expiresAt,
      verify: s.rewards.verify,
    };
  }

  /**
   * Redeems everything waiting. With ads on, the app sends the ticket of the
   * ad it showed; under server-side verification the bonus is paid when
   * AdMob's callback arrives, and until then this answers "pending". `noAd`
   * redeems when no ad could be shown, if the admin allows that. Asking
   * twice with one ticket is harmless: it reports what that ad paid.
   */
  async claimBonus(
    userId: string,
    body: { ticket?: string; noAd?: boolean },
    now = Date.now(),
  ): Promise<ClaimResult> {
    const s = await this.ads.settings();
    if (!rewardNeedsAd(s)) return this.pay(userId, 'no_ad', null);
    if (body.ticket) {
      const t = await this.prisma.rewardedAdTicket.findUnique({
        where: { id: body.ticket },
      });
      if (!t || t.userId !== userId || t.rewardKey !== CHALLENGE_REWARD_KEY) {
        throw new BadRequestException(
          'That ad can’t be used for this bonus. Watch it again to redeem.',
        );
      }
      if (t.usedAt) {
        return { state: 'claimed', amount: await this.paidWith(t.id) };
      }
      if (t.verifiedAt) return this.pay(userId, 'ssv', t.id);
      if (s.rewards.verify === 'ssv') {
        return {
          state: 'pending',
          amount: (await this.wallet(userId)).waiting,
        };
      }
      if (t.expiresAt.getTime() < now) {
        throw new BadRequestException(
          'That ad has expired. Watch it again to redeem.',
        );
      }
      return this.pay(userId, 'app', t.id);
    }
    if (body.noAd && s.rewards.noAdFallback) {
      return this.pay(userId, 'no_ad', null);
    }
    throw new BadRequestException('Watch the ad to redeem your bonus.');
  }

  /** AdMob confirmed the ad for this ticket. */
  private async payTicket(t: RewardedAdTicket): Promise<void> {
    await this.pay(t.userId, 'ssv', t.id);
  }

  /**
   * Pays every right answer still waiting, once: the ticket is used and the
   * answers are marked in the same transaction as the wallet credit, so the
   * app's claim and AdMob's callback can't both pay.
   */
  private async pay(
    userId: string,
    via: 'ssv' | 'app' | 'no_ad',
    ticketId: string | null,
  ): Promise<ClaimResult> {
    const now = new Date();
    const paid = await this.prisma.$transaction(async (tx) => {
      if (ticketId) {
        const used = await tx.rewardedAdTicket.updateMany({
          where: { id: ticketId, usedAt: null },
          data: { usedAt: now },
        });
        if (used.count === 0) return null;
      }
      const rows = await tx.$queryRaw<{ bonusP: bigint }[]>`
        UPDATE challenge_answers
           SET "claimedAt" = ${now}, "claimedVia" = ${via}, "updatedAt" = ${now}
         WHERE "userId" = ${userId} AND correct
           AND "bonusP" > 0 AND "claimedAt" IS NULL
        RETURNING "bonusP"`;
      if (rows.length === 0) return { amountP: 0n, balanceP: null };
      const amountP = rows.reduce((sum, r) => sum + BigInt(r.bonusP), 0n);
      const wallet = await tx.wallet.upsert({
        where: { userId },
        update: { balanceP: { increment: amountP } },
        create: { userId, balanceP: STARTING_BALANCE_P + amountP },
      });
      const credit = await tx.walletCredit.create({
        data: {
          userId,
          kind: WalletCreditKind.CHALLENGE_BONUS,
          amountP,
          note: `Daily challenge bonus: ${rows.length} right answer${rows.length === 1 ? '' : 's'}`,
          createdAt: now,
        },
      });
      await tx.challengeAnswer.updateMany({
        where: { userId, claimedAt: now, creditId: null },
        data: { creditId: credit.id },
      });
      return { amountP, balanceP: wallet.balanceP };
    });
    if (paid === null) {
      // The other path (the app or AdMob) paid with this ticket just now.
      return { state: 'claimed', amount: await this.paidWith(ticketId) };
    }
    const amount = paiseToRupees(paid.amountP);
    if (paid.balanceP === null) return { state: 'claimed', amount: 0 };
    this.logger.log(`[${userId}] Daily challenge bonus ₹${amount} (${via})`);
    return {
      state: 'claimed',
      amount,
      balance: paiseToRupees(paid.balanceP),
    };
  }

  /**
   * What the ad of this ticket paid (0 if nothing was waiting): its credit
   * carries the moment the ticket was used.
   */
  private async paidWith(ticketId: string | null): Promise<number> {
    const t = ticketId
      ? await this.prisma.rewardedAdTicket.findUnique({
          where: { id: ticketId },
          select: { userId: true, usedAt: true },
        })
      : null;
    if (!t?.usedAt) return 0;
    const credit = await this.prisma.walletCredit.findFirst({
      where: {
        userId: t.userId,
        kind: WalletCreditKind.CHALLENGE_BONUS,
        createdAt: t.usedAt,
      },
      select: { amountP: true },
    });
    return credit ? paiseToRupees(credit.amountP) : 0;
  }

  // ─── The admin console ────────────────────────────────────────────

  async adminView(now = Date.now()): Promise<ChallengeAdminView> {
    const cal = this.holidays.calendar();
    const [rows, bank, bonus] = await Promise.all([
      this.prisma.challengeDay.findMany({
        orderBy: { day: 'desc' },
        take: ADMIN_DAYS,
      }),
      this.prisma.challengeQuestion.findMany({
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      }),
      this.bonus(now),
    ]);
    const running = rows.find(
      (r) =>
        r.status !== ChallengeStatus.CANCELLED && r.locksAt.getTime() <= now,
    );
    const open = rows.find(
      (r) =>
        r.status === ChallengeStatus.OPEN &&
        isBankDay(r) &&
        r.locksAt.getTime() > now,
    );
    const [counts, streaks, muted, waiting, redeemed, board] =
      await Promise.all([
        this.prisma.challengeAnswer.groupBy({
          by: ['day', 'pick', 'correct'],
          where: { day: { in: rows.map((r) => r.day) } },
          _count: { _all: true },
        }),
        running
          ? this.prisma.challengePlayer.count({
              where: { lastDay: { gte: running.day } },
            })
          : 0,
        this.prisma.challengePlayer.count({ where: { notify: false } }),
        this.prisma.challengeAnswer.groupBy({
          by: ['userId'],
          where: { correct: true, claimedAt: null, bonusP: { gt: 0n } },
          _sum: { bonusP: true },
        }),
        this.prisma.challengeAnswer.aggregate({
          where: { claimedAt: { not: null } },
          _sum: { bonusP: true },
        }),
        this.board('', istDate(now).slice(0, 7), now),
      ]);
    // What the next trading day asks: its pinned question, or the next in line.
    const after = open ? cycleOf(cal, ymdOf(open.day)) : null;
    const nextDay = after
      ? (questionDay(cal, istDate(after.locksAt))?.day ?? null)
      : null;
    const nextQuestion = nextDay ? await this.pickFor(nextDay) : null;
    return {
      on: this.on(),
      bonus,
      open: open
        ? {
            day: ymdOf(open.day),
            locksAt: open.locksAt.toISOString(),
            questionId: open.questionId,
            prompt: open.prompt ?? '',
            options: open.options,
            answerIndex: open.answerIndex ?? 0,
            explanation: open.explanation ?? '',
            counts: open.options.map((_, i) =>
              counts
                .filter(
                  (c) => c.day.getTime() === open.day.getTime() && c.pick === i,
                )
                .reduce((s, c) => s + c._count._all, 0),
            ),
          }
        : null,
      next: nextDay
        ? {
            day: nextDay,
            question: nextQuestion && adminQuestion(nextQuestion),
          }
        : null,
      questions: bank.map(adminQuestion),
      days: rows.map((r) => {
        const own = counts.filter((c) => c.day.getTime() === r.day.getTime());
        const sum = (of: (c: (typeof own)[number]) => boolean) =>
          own.filter(of).reduce((s, c) => s + c._count._all, 0);
        const bankDay = isBankDay(r);
        return {
          day: ymdOf(r.day),
          status: r.status,
          locked: r.locksAt.getTime() <= now,
          bank: bankDay,
          prompt: r.prompt ?? NIFTY_PROMPT,
          options: bankDay ? r.options : NIFTY_OPTIONS,
          answerIndex: bankDay ? r.answerIndex : niftyPick(r.result),
          decidedBy: r.decidedBy,
          answers: sum(() => true),
          right: sum((c) => c.correct === true),
        };
      }),
      streaks,
      muted,
      wallet: {
        waiting: paiseToRupees(
          waiting.reduce((s, w) => s + (w._sum.bonusP ?? 0n), 0n),
        ),
        people: waiting.length,
        redeemed: paiseToRupees(redeemed._sum.bonusP ?? 0n),
      },
      board,
    };
  }

  /** The owner's switch. Off: no question, no pushes, nothing in the app. */
  async turn(on: boolean): Promise<void> {
    await this.flags.setEnabled(FEATURE_DAILY_CHALLENGE, on);
  }

  /** Adds a question at the end of the line. */
  async createQuestion(
    input: QuestionInput,
    admin: string,
  ): Promise<ChallengeQuestion> {
    const checked = checkQuestion(input);
    if (!checked.ok) throw new BadRequestException(checked.error);
    const last = await this.prisma.challengeQuestion.aggregate({
      _max: { position: true },
    });
    return this.prisma.challengeQuestion.create({
      data: {
        ...checked.value,
        position: (last._max.position ?? 0) + 1,
        createdBy: admin.slice(0, 160),
      },
    });
  }

  /**
   * Saves a question. When it's the one taking answers now, the day shows
   * the change at once; answers to an option taken away are cleared.
   */
  async updateQuestion(
    id: string,
    input: QuestionInput,
  ): Promise<{ question: ChallengeQuestion; cleared: number }> {
    const checked = checkQuestion(input);
    if (!checked.ok) throw new BadRequestException(checked.error);
    await this.questionOf(id);
    const question = await this.prisma.challengeQuestion.update({
      where: { id },
      data: checked.value,
    });
    let cleared = 0;
    const open = await this.prisma.challengeDay.findFirst({
      where: { status: ChallengeStatus.OPEN, questionId: id },
    });
    if (open) {
      const v = checked.value;
      await this.prisma.$transaction(async (tx) => {
        await tx.challengeDay.update({
          where: { day: open.day },
          data: {
            prompt: v.prompt,
            options: v.options,
            answerIndex: v.answer,
            explanation: v.explanation,
          },
        });
        const gone = await tx.challengeAnswer.updateMany({
          where: { day: open.day, pick: { gte: v.options.length } },
          data: { pick: null },
        });
        cleared = gone.count;
      });
      this.changed();
    }
    return { question, cleared };
  }

  /** Moves a question one place up or down the line. */
  async moveQuestion(id: string, up: boolean): Promise<void> {
    const rows = await this.prisma.challengeQuestion.findMany({
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
    const ids = rows.map((r) => r.id);
    const at = ids.indexOf(id);
    if (at < 0) throw new NotFoundException('That question is gone.');
    const to = up ? at - 1 : at + 1;
    if (to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to], ids[at]];
    // Numbered 1, 2, 3… in one statement.
    await this.prisma.$executeRaw`
      UPDATE challenge_questions q SET position = v.pos, "updatedAt" = now()
        FROM (SELECT id, ord::int AS pos
                FROM unnest(${ids}::text[]) WITH ORDINALITY AS t(id, ord)) v
       WHERE q.id = v.id AND q.position <> v.pos`;
  }

  /** Pins a question to a trading day still to come, or unpins it (null). */
  async pinQuestion(
    id: string,
    day: string | null,
    now = Date.now(),
  ): Promise<void> {
    await this.questionOf(id);
    if (day === null) {
      await this.prisma.challengeQuestion.update({
        where: { id },
        data: { pinnedDay: null },
      });
      return;
    }
    if (!isValidYmd(day)) throw new BadRequestException('Pick a date.');
    const cal = this.holidays.calendar();
    const c = cycleOf(cal, day);
    if (!c) {
      throw new BadRequestException(
        `${day} isn’t a trading day: no question is asked on it.`,
      );
    }
    if (c.opensAt <= now) {
      throw new BadRequestException(
        'That day’s question has opened already. Pick a later day, or change the open question above.',
      );
    }
    await this.prisma.$transaction([
      this.prisma.challengeQuestion.updateMany({
        where: { pinnedDay: dateOf(day), id: { not: id } },
        data: { pinnedDay: null },
      }),
      this.prisma.challengeQuestion.update({
        where: { id },
        data: { pinnedDay: dateOf(day), active: true },
      }),
    ]);
  }

  /** Puts a question in or out of the line; out, it is never asked again. */
  async setActive(id: string, active: boolean): Promise<void> {
    await this.questionOf(id);
    await this.prisma.challengeQuestion.update({
      where: { id },
      data: active ? { active } : { active, pinnedDay: null },
    });
  }

  /** Deletes a question; the days that asked it keep their copy. */
  async deleteQuestion(id: string): Promise<ChallengeQuestion> {
    const q = await this.questionOf(id);
    const open = await this.prisma.challengeDay.findFirst({
      where: { status: ChallengeStatus.OPEN, questionId: id },
    });
    if (open) {
      throw new ConflictException(
        'It’s the question taking answers now. Change the open question first.',
      );
    }
    await this.prisma.challengeQuestion.delete({ where: { id } });
    return q;
  }

  /**
   * Asks another question for the day taking answers. The answers so far
   * were to the old question: they're removed, and those people can answer
   * again (their streak already counts the day).
   */
  async swapOpen(
    ymd: string,
    questionId: string,
    admin: string,
    now = Date.now(),
  ): Promise<{ removed: number; question: ChallengeQuestion }> {
    const day = dateOf(ymd);
    const row = await this.prisma.challengeDay.findUnique({ where: { day } });
    if (
      !row ||
      row.status !== ChallengeStatus.OPEN ||
      !isBankDay(row) ||
      row.locksAt.getTime() <= now
    ) {
      throw new ConflictException('That day isn’t taking answers.');
    }
    const q = await this.questionOf(questionId);
    if (q.id === row.questionId) {
      throw new BadRequestException('That’s the question already asked.');
    }
    const removed = await this.prisma.$transaction(async (tx) => {
      const gone = await tx.challengeAnswer.deleteMany({ where: { day } });
      await tx.challengeDay.update({
        where: { day },
        data: {
          questionId: q.id,
          prompt: q.prompt,
          options: q.options,
          answerIndex: q.answer,
          explanation: q.explanation,
          decidedBy: admin.slice(0, 160),
        },
      });
      // The old question was hardly asked: back in line as never asked.
      if (row.questionId) {
        await tx.challengeQuestion.updateMany({
          where: { id: row.questionId, askedOn: day },
          data: { askedOn: null },
        });
      }
      await tx.challengeQuestion.update({
        where: { id: q.id },
        data: { askedOn: day, active: true },
      });
      return gone.count;
    });
    this.changed();
    return { removed, question: q };
  }

  private async questionOf(id: string): Promise<ChallengeQuestion> {
    const q = await this.prisma.challengeQuestion.findUnique({ where: { id } });
    if (!q) throw new NotFoundException('That question is gone.');
    return q;
  }

  // ─── Kept in memory ───────────────────────────────────────────────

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

  /** How many answered a day and how many were right. */
  private async dayCounts(day: string, now: number): Promise<Counts> {
    const kept = this.counts.get(day);
    if (kept && now - kept.at < COUNTS_KEPT_MS) return kept.counts;
    const rows = await this.prisma.challengeAnswer.groupBy({
      by: ['correct'],
      where: {
        day: dateOf(day),
        OR: [{ pick: { not: null } }, { choice: { not: null } }],
      },
      _count: { _all: true },
    });
    const counts = {
      answered: rows.reduce((s, r) => s + r._count._all, 0),
      right: rows.find((r) => r.correct === true)?._count._all ?? 0,
    };
    if (this.counts.size > 20) this.counts.clear();
    this.counts.set(day, { at: now, counts });
    return counts;
  }

  /** How many have answered the open question, from a few on. */
  private async answered(day: string, now: number): Promise<number | null> {
    const { answered } = await this.dayCounts(day, now);
    return answered >= COUNTS_FROM ? answered : null;
  }
}
