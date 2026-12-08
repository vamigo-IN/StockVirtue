import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  BonusQuiz,
  BonusQuizAttempt,
  BonusQuizEntry,
  Prisma,
} from '@prisma/client';
import { paiseToRupees } from '../common/money';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  type QuizQuestion,
  storedQuestions,
  withoutAnswers,
} from './academy-content';
import { EditRefused, StaleEdit } from './academy-editor.service';
import {
  type BonusQuizInput,
  KEPT,
  sameMoney,
  sameRules,
  savedQuizInput,
} from './academy-forms';
import {
  FINALIZE_AFTER_MS,
  type GradedTry,
  type QuizStatus,
  type Scoring,
  type Standing,
  SUBMIT_GRACE_MS,
  gradeTry,
  ordinal,
  passMark,
  prizeFor,
  quizStatus,
  standingOf,
  tryDeadline,
} from './bonus-quiz-rules';
import {
  BonusView,
  ClaimResult,
  LearningRewardsService,
  Tx,
  quizRewardKey,
} from './learning-rewards.service';

/** An unfinished try with time left: the app can go back to it. */
export interface OpenTry {
  attemptId: string;
  number: number;
  deadline: string;
}

/** The caller's standing in a quiz. */
export interface MyStanding {
  attempts: number;
  attemptsLeft: number;
  bestRight: number;
  bestDurationMs: number;
  passed: boolean;
  score: number;
  /** Final once the quiz is settled; while it runs, where they'd be now. Passers only. */
  rank: number | null;
  /** Rupees: the prize paid, once settled. */
  prize: number | null;
  open: OpenTry | null;
}

export interface QuizView {
  id: string;
  title: string;
  description: string;
  status: QuizStatus;
  startsAt: string;
  endsAt: string;
  questions: number;
  timeLimitSec: number;
  maxAttempts: number;
  passPercent: number;
  /** Right answers needed in one try to pass. */
  passMark: number;
  /** The reward for passing, for this person. */
  reward: BonusView;
  /** Rupees: 1st, 2nd, 3rd. */
  prizes: [number, number, number];
  scoring: Scoring;
  me: MyStanding | null;
}

export interface LeaderRow {
  rank: number;
  /** The person's display name; null when they haven't set one. */
  name: string | null;
  score: number;
  bestRight: number;
  bestDurationMs: number;
  attempts: number;
  /** Rupees, once settled. */
  prize: number | null;
  me: boolean;
}

export interface ReviewItem {
  question: string;
  options: string[];
  answer: number;
  why: string;
  /** What this person chose in their best try (-1: skipped). */
  chosen: number;
}

export interface QuizDetail extends QuizView {
  serverNow: string;
  /** People who have passed so far. */
  passers: number;
  /** The top ten who passed, best first. */
  leaders: LeaderRow[];
  /** Once the quiz is over: the person's best try, with the answers. */
  review: ReviewItem[] | null;
}

export interface StartedTry {
  attemptId: string;
  number: number;
  deadline: string;
  serverNow: string;
  questions: { question: string; options: string[] }[];
}

export interface TryResult {
  right: number;
  total: number;
  /** This try reached the pass mark. */
  passed: boolean;
  passMark: number;
  /** Handed in after its time ran out: graded as all wrong. */
  timedOut: boolean;
  me: MyStanding;
  reward: BonusView;
}

export interface AdminQuizRow {
  quiz: BonusQuiz;
  status: QuizStatus;
  participants: number;
  passers: number;
  tries: number;
}

export interface AdminEntryRow extends BonusQuizEntry {
  /** emailAlias: the account's email address. */
  user: { emailAlias: string | null; displayName: string | null };
}

/** How often ended quizzes are looked for and settled. */
const SETTLE_EVERY_MS = 60_000;
/** A try isn't started with less time than this before the quiz closes. */
const MIN_TRY_MS = 10_000;
/** Ended quizzes stay on the app's list this long. */
const LIST_ENDED_FOR_MS = 7 * 24 * 60 * 60_000;
const LEADERS = 10;

const RANK_ORDER: Prisma.BonusQuizEntryOrderByWithRelationInput[] = [
  { score: 'desc' },
  { bestAt: 'asc' },
  { attempts: 'asc' },
  { userId: 'asc' },
];

function rupees(paise: bigint): number {
  return paiseToRupees(paise);
}

function inr(paise: bigint): string {
  return `₹${rupees(paise).toLocaleString('en-IN')}`;
}

function scoringOf(q: BonusQuiz): Scoring {
  return {
    pointsRight: q.pointsRight,
    penaltyWrong: q.penaltyWrong,
    penaltyRetry: q.penaltyRetry,
    speedBonus: q.speedBonus,
  };
}

function prizesOf(q: BonusQuiz): [bigint, bigint, bigint] {
  return [q.prize1P, q.prize2P, q.prize3P];
}

function isUniqueClash(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * Bonus quizzes (owner, 8 Dec 2026). The admin console makes them; the app
 * lists them in the Academy. A person starts a try (the server keeps the
 * time), hands in their answers, and sees only how many were right while
 * the quiz runs, so a retry is still a test. Passing earns the reward,
 * claimed like an Academy bonus. A minute after the quiz closes it's
 * settled: tries never handed in count as all wrong, everyone who passed
 * is ranked (bonus-quiz-rules.ts) and the top three are paid their prizes.
 * Settling happens once: the first to mark the quiz finalized does it, in
 * one transaction with the payments.
 */
@Injectable()
export class BonusQuizzesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BonusQuizzesService.name);
  private timer: NodeJS.Timeout | null = null;
  private settling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rewards: LearningRewardsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.settleDue(), SETTLE_EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── The app ──────────────────────────────────────────────────────

  /** Live and upcoming quizzes, then those that ended this past week. */
  async list(
    userId: string,
    now = new Date(),
  ): Promise<{ serverNow: string; quizzes: QuizView[] }> {
    const rows = await this.prisma.bonusQuiz.findMany({
      where: {
        published: true,
        endsAt: { gt: new Date(now.getTime() - LIST_ENDED_FOR_MS) },
      },
      orderBy: { endsAt: 'asc' },
    });
    const order: Record<QuizStatus, number> = {
      live: 0,
      upcoming: 1,
      ended: 2,
      finished: 2,
      draft: 3,
    };
    const sorted = rows
      .map((q) => ({ q, status: quizStatus(q, now) }))
      .sort((a, b) => {
        const byStatus = order[a.status] - order[b.status];
        if (byStatus) return byStatus;
        if (a.status === 'upcoming') {
          return a.q.startsAt.getTime() - b.q.startsAt.getTime();
        }
        if (a.status === 'live') {
          return a.q.endsAt.getTime() - b.q.endsAt.getTime();
        }
        return b.q.endsAt.getTime() - a.q.endsAt.getTime();
      });
    const quizzes = await Promise.all(
      sorted.map(({ q }) => this.view(q, userId, now)),
    );
    return { serverNow: now.toISOString(), quizzes };
  }

  async detail(
    userId: string,
    id: string,
    now = new Date(),
  ): Promise<QuizDetail> {
    let quiz = await this.publishedQuiz(id);
    // Over but not settled yet (the timer runs every minute): settle now.
    if (
      !quiz.finalizedAt &&
      now.getTime() >= quiz.endsAt.getTime() + FINALIZE_AFTER_MS
    ) {
      await this.settle(quiz.id, now).catch((err: unknown) =>
        this.logger.warn(`settling ${quiz.id} on read failed: ${String(err)}`),
      );
      quiz = await this.publishedQuiz(id);
    }
    const [view, leaders, passers] = await Promise.all([
      this.view(quiz, userId, now),
      this.leaders(quiz, userId),
      this.prisma.bonusQuizEntry.count({
        where: { quizId: quiz.id, passed: true },
      }),
    ]);
    const status = quizStatus(quiz, now);
    const review =
      status === 'ended' || status === 'finished'
        ? await this.review(quiz, userId)
        : null;
    return {
      ...view,
      serverNow: now.toISOString(),
      passers,
      leaders,
      review,
    };
  }

  /**
   * Starts a try, or hands back the one still running. Every try begun
   * counts towards the limit and the retry penalty; one not handed in
   * before its time runs out counts as all wrong.
   */
  async start(
    userId: string,
    id: string,
    now = new Date(),
  ): Promise<StartedTry> {
    const quiz = await this.publishedQuiz(id);
    const status = quizStatus(quiz, now);
    if (status === 'upcoming') {
      throw new BadRequestException('This quiz hasn’t opened yet.');
    }
    if (status !== 'live') {
      throw new BadRequestException('This quiz has closed.');
    }
    const questions = storedQuestions(quiz.questions);
    for (let round = 0; ; round++) {
      try {
        const attempt = await this.prisma.$transaction(async (tx) => {
          await this.expireTries(tx, quiz, now, userId);
          const tries = await tx.bonusQuizAttempt.findMany({
            where: { quizId: quiz.id, userId },
            orderBy: { number: 'asc' },
          });
          const open = tries.find(
            (t) => t.right === null && t.deadline.getTime() > now.getTime(),
          );
          if (open) return open;
          if (tries.length >= quiz.maxAttempts) {
            throw new BadRequestException(
              quiz.maxAttempts === 1
                ? 'You’ve had your try at this quiz.'
                : `You’ve used all ${quiz.maxAttempts} tries at this quiz.`,
            );
          }
          const deadline = tryDeadline(now, quiz.timeLimitSec, quiz.endsAt);
          if (deadline.getTime() - now.getTime() < MIN_TRY_MS) {
            throw new BadRequestException('This quiz is about to close.');
          }
          const created = await tx.bonusQuizAttempt.create({
            data: {
              quizId: quiz.id,
              userId,
              number: tries.length + 1,
              startedAt: now,
              deadline,
              answers: [],
            },
          });
          await this.refreshEntry(tx, quiz, userId, now);
          return created;
        });
        return {
          attemptId: attempt.id,
          number: attempt.number,
          deadline: attempt.deadline.toISOString(),
          serverNow: now.toISOString(),
          questions: withoutAnswers(questions),
        };
      } catch (err) {
        // Two starts at once: one made the try; go again to hand it back.
        if (isUniqueClash(err) && round === 0) continue;
        throw err;
      }
    }
  }

  /**
   * Grades a try. While the quiz runs, the reply says how many answers were
   * right, not which: the answers come out when the quiz is over. Answers
   * that arrive after the try's time (and a short grace for the network)
   * count as all wrong. Handing in the same try again returns its result.
   */
  async submit(
    userId: string,
    id: string,
    attemptId: string,
    answers: number[],
    now = new Date(),
  ): Promise<TryResult> {
    const quiz = await this.publishedQuiz(id);
    const questions = storedQuestions(quiz.questions);
    if (answers.length !== questions.length) {
      throw new BadRequestException(
        `Send an answer for each of the ${questions.length} questions (-1 to skip one).`,
      );
    }
    answers.forEach((a, i) => {
      if (a < -1 || a >= questions[i].options.length) {
        throw new BadRequestException(
          `Question ${i + 1} has no option ${a + 1}.`,
        );
      }
    });
    const outcome = await this.prisma.$transaction(async (tx) => {
      const attempt = await tx.bonusQuizAttempt.findFirst({
        where: { id: attemptId, quizId: quiz.id, userId },
      });
      if (!attempt) throw new NotFoundException('There’s no such try.');
      let graded: BonusQuizAttempt = attempt;
      let timedOut = attempt.right !== null && attempt.submittedAt === null;
      if (attempt.right === null) {
        const late =
          now.getTime() > attempt.deadline.getTime() + SUBMIT_GRACE_MS;
        const marks = late ? null : gradeTry(questions, answers);
        const durationMs = Math.max(
          0,
          Math.min(now.getTime(), attempt.deadline.getTime()) -
            attempt.startedAt.getTime(),
        );
        const data = marks
          ? {
              answers,
              right: marks.right,
              wrong: marks.wrong,
              durationMs,
              submittedAt: now,
            }
          : {
              answers: [],
              right: 0,
              wrong: questions.length,
              durationMs:
                attempt.deadline.getTime() - attempt.startedAt.getTime(),
            };
        const res = await tx.bonusQuizAttempt.updateMany({
          where: { id: attempt.id, right: null },
          data,
        });
        if (res.count === 1) {
          graded = {
            ...attempt,
            ...data,
            submittedAt: data.submittedAt ?? null,
          };
          timedOut = !marks;
        } else {
          graded =
            (await tx.bonusQuizAttempt.findUnique({
              where: { id: attempt.id },
            })) ?? attempt;
          timedOut = graded.submittedAt === null;
        }
      }
      const standing = await this.refreshEntry(tx, quiz, userId, now);
      return { graded, timedOut, standing };
    });
    if (outcome.standing.passed) {
      await this.rewards.earnFor(userId, quizRewardKey(quiz.id), quiz.rewardP);
    }
    const mark = passMark(questions.length, quiz.passPercent);
    const right = outcome.graded.right ?? 0;
    const [me, reward] = await Promise.all([
      this.myStanding(quiz, userId, now),
      this.rewardView(quiz, userId),
    ]);
    return {
      right,
      total: questions.length,
      passed: !outcome.timedOut && right >= mark,
      passMark: mark,
      timedOut: outcome.timedOut,
      me: me ?? this.emptyStanding(quiz),
      reward,
    };
  }

  /** A ticket for the rewarded ad that claims the quiz's reward. */
  async rewardTicket(userId: string, id: string) {
    await this.publishedQuiz(id);
    return this.rewards.ticketFor(userId, quizRewardKey(id), 'quiz_bonus');
  }

  /** Claims the reward for passing (as an Academy bonus is claimed). */
  async rewardClaim(
    userId: string,
    id: string,
    body: { ticket?: string; noAd?: boolean },
  ): Promise<ClaimResult> {
    return this.rewards.claimFor(userId, quizRewardKey(id), body);
  }

  // ─── The admin console ────────────────────────────────────────────

  async adminList(now = new Date()): Promise<AdminQuizRow[]> {
    const [quizzes, entries, passers, tries] = await Promise.all([
      this.prisma.bonusQuiz.findMany({ orderBy: { startsAt: 'desc' } }),
      this.prisma.bonusQuizEntry.groupBy({
        by: ['quizId'],
        _count: { _all: true },
      }),
      this.prisma.bonusQuizEntry.groupBy({
        by: ['quizId'],
        where: { passed: true },
        _count: { _all: true },
      }),
      this.prisma.bonusQuizAttempt.groupBy({
        by: ['quizId'],
        _count: { _all: true },
      }),
    ]);
    const count = (rows: { quizId: string; _count: { _all: number } }[]) =>
      new Map(rows.map((r) => [r.quizId, r._count._all]));
    const e = count(entries);
    const p = count(passers);
    const t = count(tries);
    return quizzes.map((quiz) => ({
      quiz,
      status: quizStatus(quiz, now),
      participants: e.get(quiz.id) ?? 0,
      passers: p.get(quiz.id) ?? 0,
      tries: t.get(quiz.id) ?? 0,
    }));
  }

  async adminQuiz(id: string): Promise<{
    quiz: BonusQuiz;
    tries: number;
    entries: AdminEntryRow[];
  } | null> {
    const quiz = await this.prisma.bonusQuiz.findUnique({ where: { id } });
    if (!quiz) return null;
    const [tries, entries] = await Promise.all([
      this.prisma.bonusQuizAttempt.count({ where: { quizId: id } }),
      this.prisma.bonusQuizEntry.findMany({
        where: { quizId: id },
        orderBy: [{ passed: 'desc' }, ...RANK_ORDER],
        take: 100,
        include: { user: { select: { emailAlias: true, displayName: true } } },
      }),
    ]);
    return { quiz, tries, entries };
  }

  async create(input: BonusQuizInput): Promise<BonusQuiz> {
    if (!input.startsAt || !input.endsAt) {
      throw new EditRefused('Pick when the quiz opens and closes.');
    }
    if (input.endsAt.getTime() <= Date.now()) {
      throw new EditRefused('The quiz must close in the future.');
    }
    return this.prisma.bonusQuiz.create({
      data: {
        title: input.title,
        description: input.description,
        published: input.published,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        timeLimitSec: input.timeLimitSec,
        maxAttempts: input.maxAttempts,
        passPercent: input.passPercent,
        rewardP: input.rewardP,
        prize1P: input.prizesP[0],
        prize2P: input.prizesP[1],
        prize3P: input.prizesP[2],
        ...input.scoring,
        questions: input.questions as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Saves the form. Once anyone has started a try, the opening time, the
   * questions, the time, the tries, the pass mark and the scoring stay as
   * they were (changing them mid-quiz would be unfair); once settled, so do
   * the closing time and the money. Returns what was asked to change but
   * kept as it was, to say so.
   */
  async update(
    id: string,
    input: BonusQuizInput,
    version: Date,
    now = new Date(),
  ): Promise<{ kept: string[] }> {
    const current = await this.prisma.bonusQuiz.findUnique({ where: { id } });
    if (!current) throw new EditRefused('That quiz no longer exists.');
    if (!input.startsAt || !input.endsAt) {
      throw new EditRefused('Pick when the quiz opens and closes.');
    }
    const settled = current.finalizedAt !== null;
    const started =
      settled ||
      (await this.prisma.bonusQuizAttempt.count({ where: { quizId: id } })) > 0;
    const saved = savedQuizInput(current);
    const kept: string[] = [];
    const data: Prisma.BonusQuizUpdateManyMutationInput = {
      title: input.title,
      description: input.description,
      published: input.published,
    };
    const opening = input.startsAt.getTime() !== current.startsAt.getTime();
    const closing = input.endsAt.getTime() !== current.endsAt.getTime();
    if (started) {
      if (opening) kept.push(KEPT.opening);
    } else if (opening) {
      data.startsAt = input.startsAt;
    }
    if (settled) {
      if (closing) kept.push(KEPT.closing);
      if (!sameMoney(input, saved)) kept.push(KEPT.money);
    } else {
      // Closing early is "End now": a new close is no earlier than now.
      if (closing) {
        data.endsAt = new Date(Math.max(input.endsAt.getTime(), now.getTime()));
      }
      const startsAt = (data.startsAt as Date | undefined) ?? current.startsAt;
      const endsAt = (data.endsAt as Date | undefined) ?? current.endsAt;
      if (startsAt > endsAt) data.startsAt = endsAt;
      data.rewardP = input.rewardP;
      data.prize1P = input.prizesP[0];
      data.prize2P = input.prizesP[1];
      data.prize3P = input.prizesP[2];
    }
    if (started) {
      if (!sameRules(input, saved)) kept.push(KEPT.rules);
    } else {
      Object.assign(data, {
        timeLimitSec: input.timeLimitSec,
        maxAttempts: input.maxAttempts,
        passPercent: input.passPercent,
        ...input.scoring,
        questions: input.questions as unknown as Prisma.InputJsonValue,
      });
    }
    const res = await this.prisma.bonusQuiz.updateMany({
      where: { id, updatedAt: version },
      data,
    });
    if (res.count === 0) {
      throw new StaleEdit(
        'Someone saved this quiz after you opened it. Your changes are below: check them against the latest version and save again.',
      );
    }
    return { kept };
  }

  /** Deletes a quiz nobody has tried. */
  async remove(id: string): Promise<void> {
    const tries = await this.prisma.bonusQuizAttempt.count({
      where: { quizId: id },
    });
    if (tries > 0) {
      throw new EditRefused(
        'People have taken this quiz, so it stays on record: unpublish it to hide it, or end it.',
      );
    }
    await this.prisma.bonusQuiz.deleteMany({ where: { id } });
  }

  /** Closes a running quiz now; it's settled a minute later. */
  async endNow(id: string, now = new Date()): Promise<void> {
    const quiz = await this.prisma.bonusQuiz.findUnique({ where: { id } });
    if (!quiz) throw new EditRefused('That quiz no longer exists.');
    if (quiz.finalizedAt)
      throw new EditRefused('This quiz is already settled.');
    if (quiz.startsAt.getTime() > now.getTime()) {
      throw new EditRefused(
        'This quiz hasn’t opened yet: untick Published to hide it, or delete it.',
      );
    }
    if (quiz.endsAt.getTime() <= now.getTime()) return;
    await this.prisma.bonusQuiz.update({
      where: { id },
      data: { endsAt: now },
    });
  }

  // ─── Settling ─────────────────────────────────────────────────────

  /** Settles every published quiz that ended over a grace period ago. */
  async settleDue(now = new Date()): Promise<number> {
    if (this.settling) return 0;
    this.settling = true;
    try {
      const due = await this.prisma.bonusQuiz.findMany({
        where: {
          published: true,
          finalizedAt: null,
          endsAt: { lte: new Date(now.getTime() - FINALIZE_AFTER_MS) },
        },
        select: { id: true },
      });
      let settled = 0;
      for (const { id } of due) {
        try {
          if (await this.settle(id, now)) settled++;
        } catch (err) {
          this.logger.error(`Settling bonus quiz ${id} failed: ${String(err)}`);
        }
      }
      return settled;
    } catch (err) {
      this.logger.warn(`Looking for quizzes to settle failed: ${String(err)}`);
      return 0;
    } finally {
      this.settling = false;
    }
  }

  /**
   * Settles one quiz: marks it finalized (only one caller gets past that),
   * grades the tries that ran out, ranks those who passed and pays the top
   * three, all in one transaction; then tells the winners. False when it
   * was already settled (or isn't due).
   */
  async settle(id: string, now = new Date()): Promise<boolean> {
    const winners = await this.prisma.$transaction(
      async (tx) => {
        const claimed = await tx.bonusQuiz.updateMany({
          where: {
            id,
            published: true,
            finalizedAt: null,
            endsAt: { lte: new Date(now.getTime() - FINALIZE_AFTER_MS) },
          },
          data: { finalizedAt: now },
        });
        if (claimed.count === 0) return null;
        const quiz = await tx.bonusQuiz.findUniqueOrThrow({ where: { id } });
        await this.expireTries(tx, quiz, now);
        const ranked = await tx.bonusQuizEntry.findMany({
          where: { quizId: id, passed: true },
          orderBy: RANK_ORDER,
          select: { userId: true },
        });
        if (ranked.length) {
          const userIds = ranked.map((r) => r.userId);
          const ranks = ranked.map((_, i) => i + 1);
          await tx.$executeRaw`
            UPDATE "bonus_quiz_entries" AS e
            SET "rank" = v.rank
            FROM unnest(${userIds}::text[], ${ranks}::int[]) AS v("userId", rank)
            WHERE e."quizId" = ${id}::uuid AND e."userId" = v."userId"`;
        }
        const paid: { userId: string; rank: number; prizeP: bigint }[] = [];
        for (const [i, { userId }] of ranked.slice(0, 3).entries()) {
          const rank = i + 1;
          const prizeP = prizeFor(rank, prizesOf(quiz));
          if (prizeP <= 0n) continue;
          await tx.bonusQuizEntry.update({
            where: { quizId_userId: { quizId: id, userId } },
            data: { prizeP },
          });
          await this.rewards.payPrize(tx, {
            userId,
            quizId: id,
            amountP: prizeP,
            note: `Bonus quiz prize: ${ordinal(rank)} in ${quiz.title}`,
          });
          paid.push({ userId, rank, prizeP });
        }
        return { quiz, paid, ranked: ranked.length };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    if (!winners) return false;
    const { quiz, paid } = winners;
    this.logger.log(
      `Bonus quiz ${quiz.id} settled: ${winners.ranked} passed, ${paid.length} prizes paid`,
    );
    for (const w of paid) {
      await this.notifications
        .createOnce(w.userId, `bonus-quiz:${quiz.id}:prize`, {
          kind: 'bonus-quiz',
          title: `You came ${ordinal(w.rank)} in ${quiz.title}!`,
          body: `Your ${inr(w.prizeP)} prize is in your cash balance.`,
          data: { bonusQuizId: quiz.id },
        })
        .catch((err: unknown) =>
          this.logger.warn(
            `Prize notice for ${w.userId} failed: ${String(err)}`,
          ),
        );
    }
    return true;
  }

  // ─── Inside ───────────────────────────────────────────────────────

  private async publishedQuiz(id: string): Promise<BonusQuiz> {
    const quiz = /^[0-9a-f-]{36}$/i.test(id)
      ? await this.prisma.bonusQuiz.findUnique({ where: { id } })
      : null;
    if (!quiz || !quiz.published) {
      throw new NotFoundException('There’s no such quiz.');
    }
    return quiz;
  }

  /**
   * Grades tries whose time (and grace) ran out with nothing handed in: all
   * wrong. For one person, or (settling) everyone. Their standings follow.
   */
  private async expireTries(
    tx: Tx,
    quiz: BonusQuiz,
    now: Date,
    userId?: string,
  ): Promise<void> {
    const stale = await tx.bonusQuizAttempt.findMany({
      where: {
        quizId: quiz.id,
        right: null,
        deadline: { lt: new Date(now.getTime() - SUBMIT_GRACE_MS) },
        ...(userId ? { userId } : {}),
      },
    });
    if (!stale.length) return;
    const total = storedQuestions(quiz.questions).length;
    for (const t of stale) {
      await tx.bonusQuizAttempt.updateMany({
        where: { id: t.id, right: null },
        data: {
          answers: [],
          right: 0,
          wrong: total,
          durationMs: t.deadline.getTime() - t.startedAt.getTime(),
        },
      });
    }
    for (const who of new Set(stale.map((t) => t.userId))) {
      await this.refreshEntry(tx, quiz, who, now);
    }
  }

  /** Works out a person's standing again from all their tries and saves it. */
  private async refreshEntry(
    tx: Tx,
    quiz: BonusQuiz,
    userId: string,
    now: Date,
  ): Promise<Standing> {
    const tries = await tx.bonusQuizAttempt.findMany({
      where: { quizId: quiz.id, userId },
      orderBy: { number: 'asc' },
    });
    const graded: GradedTry[] = tries
      .filter((t) => t.right !== null)
      .map((t) => ({
        right: t.right ?? 0,
        wrong: t.wrong ?? 0,
        durationMs: t.durationMs ?? 0,
        at: t.submittedAt ?? t.deadline,
        submitted: t.submittedAt !== null,
      }));
    const standing = standingOf({
      tries: graded,
      started: tries.length,
      total: storedQuestions(quiz.questions).length,
      timeLimitSec: quiz.timeLimitSec,
      passPercent: quiz.passPercent,
      scoring: scoringOf(quiz),
      now,
    });
    await tx.bonusQuizEntry.upsert({
      where: { quizId_userId: { quizId: quiz.id, userId } },
      create: { quizId: quiz.id, userId, ...standing },
      update: standing,
    });
    return standing;
  }

  private rewardView(quiz: BonusQuiz, userId: string): Promise<BonusView> {
    return this.rewards.viewFor(userId, quizRewardKey(quiz.id), () =>
      rupees(quiz.rewardP),
    );
  }

  private async view(
    quiz: BonusQuiz,
    userId: string,
    now: Date,
  ): Promise<QuizView> {
    const total = storedQuestions(quiz.questions).length;
    const [me, reward] = await Promise.all([
      this.myStanding(quiz, userId, now),
      this.rewardView(quiz, userId),
    ]);
    return {
      id: quiz.id,
      title: quiz.title,
      description: quiz.description,
      status: quizStatus(quiz, now),
      startsAt: quiz.startsAt.toISOString(),
      endsAt: quiz.endsAt.toISOString(),
      questions: total,
      timeLimitSec: quiz.timeLimitSec,
      maxAttempts: quiz.maxAttempts,
      passPercent: quiz.passPercent,
      passMark: passMark(total, quiz.passPercent),
      reward,
      prizes: [
        rupees(quiz.prize1P),
        rupees(quiz.prize2P),
        rupees(quiz.prize3P),
      ],
      scoring: scoringOf(quiz),
      me,
    };
  }

  private emptyStanding(quiz: BonusQuiz): MyStanding {
    return {
      attempts: 0,
      attemptsLeft: quiz.maxAttempts,
      bestRight: 0,
      bestDurationMs: 0,
      passed: false,
      score: 0,
      rank: null,
      prize: null,
      open: null,
    };
  }

  private async myStanding(
    quiz: BonusQuiz,
    userId: string,
    now: Date,
  ): Promise<MyStanding | null> {
    const [entry, open] = await Promise.all([
      this.prisma.bonusQuizEntry.findUnique({
        where: { quizId_userId: { quizId: quiz.id, userId } },
      }),
      this.prisma.bonusQuizAttempt.findFirst({
        where: {
          quizId: quiz.id,
          userId,
          right: null,
          deadline: { gt: now },
        },
        orderBy: { number: 'desc' },
      }),
    ]);
    if (!entry) return null;
    let rank = entry.rank;
    if (rank === null && entry.passed && !quiz.finalizedAt) {
      rank =
        1 +
        (await this.prisma.bonusQuizEntry.count({
          where: {
            quizId: quiz.id,
            passed: true,
            OR: [
              { score: { gt: entry.score } },
              { score: entry.score, bestAt: { lt: entry.bestAt } },
              {
                score: entry.score,
                bestAt: entry.bestAt,
                attempts: { lt: entry.attempts },
              },
              {
                score: entry.score,
                bestAt: entry.bestAt,
                attempts: entry.attempts,
                userId: { lt: entry.userId },
              },
            ],
          },
        }));
    }
    return {
      attempts: entry.attempts,
      attemptsLeft: Math.max(0, quiz.maxAttempts - entry.attempts),
      bestRight: entry.bestRight,
      bestDurationMs: entry.bestDurationMs,
      passed: entry.passed,
      score: entry.score,
      rank,
      prize: entry.prizeP !== null ? rupees(entry.prizeP) : null,
      open: open
        ? {
            attemptId: open.id,
            number: open.number,
            deadline: open.deadline.toISOString(),
          }
        : null,
    };
  }

  private async leaders(quiz: BonusQuiz, userId: string): Promise<LeaderRow[]> {
    const rows = await this.prisma.bonusQuizEntry.findMany({
      where: { quizId: quiz.id, passed: true },
      orderBy: RANK_ORDER,
      take: LEADERS,
      include: { user: { select: { displayName: true } } },
    });
    return rows.map((r, i) => ({
      rank: r.rank ?? i + 1,
      name: r.user.displayName ?? null,
      score: r.score,
      bestRight: r.bestRight,
      bestDurationMs: r.bestDurationMs,
      attempts: r.attempts,
      prize: r.prizeP !== null ? rupees(r.prizeP) : null,
      me: r.userId === userId,
    }));
  }

  /** The person's best try with the answers (the quiz is over). */
  private async review(
    quiz: BonusQuiz,
    userId: string,
  ): Promise<ReviewItem[] | null> {
    const questions: QuizQuestion[] = storedQuestions(quiz.questions);
    const tries = await this.prisma.bonusQuizAttempt.findMany({
      where: { quizId: quiz.id, userId, right: { not: null } },
      orderBy: [{ right: 'desc' }, { number: 'asc' }],
      take: 1,
    });
    const best = tries[0];
    return questions.map((q, i) => ({
      question: q.question,
      options: q.options,
      answer: q.answer,
      why: q.why,
      chosen: best?.answers[i] ?? -1,
    }));
  }
}
