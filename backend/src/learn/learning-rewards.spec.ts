// firebase-admin is ESM-only under Jest; nothing here touches it.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

import {
  LearningReward,
  RewardedAdTicket,
  WalletCreditKind,
} from '@prisma/client';
import { AppAdsSettings, defaultSettings } from '../app-ads/app-ads.config';
import { RewardHandler } from '../app-ads/rewarded-tickets.service';
import type { QuizQuestion } from './academy-content';
import { LearnService } from './learn.service';
import { LearningRewardsService } from './learning-rewards.service';

const START = 100_000_000n; // ₹10 lakh in paise, as at sign-up

/** The published lessons' quizzes, as the catalog serves them. */
const QUIZZES: Record<string, QuizQuestion[]> = {
  candles: [
    { question: 'Q1', options: ['a', 'b', 'c', 'd'], answer: 1, why: 'w1' },
    { question: 'Q2', options: ['a', 'b', 'c', 'd'], answer: 3, why: 'w2' },
    { question: 'Q3', options: ['yes', 'no'], answer: 0, why: 'w3' },
  ],
  sr: [{ question: 'S1', options: ['w', 'x', 'y', 'z'], answer: 2, why: 'ws' }],
  // A lesson with no quiz: it completes once read, with no bonus.
  reading: [],
};

const catalog = {
  lesson: (id: string) =>
    Promise.resolve(
      id in QUIZZES ? { id, title: `Lesson ${id}`, quiz: QUIZZES[id] } : null,
    ),
  lessonTitle: (id: string) =>
    Promise.resolve(id in QUIZZES ? `Lesson ${id}` : null),
  totalLessons: () => Promise.resolve(Object.keys(QUIZZES).length),
  publishedLessonIds: () => Promise.resolve(Object.keys(QUIZZES)),
};

/** In-memory stand-ins for the tables the Academy bonus touches. */
function world(initial: Partial<AppAdsSettings['rewards']> = {}) {
  let settings: AppAdsSettings = {
    ...defaultSettings(),
    enabled: true,
    rewards: { ...defaultSettings().rewards, ...initial },
  };
  const rewards = new Map<string, LearningReward>();
  const tickets = new Map<string, RewardedAdTicket>();
  const wallets = new Map<string, bigint>();
  const credits: { userId: string; kind: WalletCreditKind; amountP: bigint }[] =
    [];
  const attempts: { lessonId: string; score: number; passed: boolean }[] = [];
  const completed = new Set<string>();
  let n = 0;
  const rkey = (userId: string, rewardKey: string) => `${userId}|${rewardKey}`;
  const byId = (id: string) => [...rewards.values()].find((r) => r.id === id);

  const prisma = {
    learningReward: {
      findUnique: ({
        where,
      }: {
        where: { userId_rewardKey: { userId: string; rewardKey: string } };
      }) => {
        const k = where.userId_rewardKey;
        const row = rewards.get(rkey(k.userId, k.rewardKey));
        // A copy, as a database read is: later writes don't reach it.
        return Promise.resolve(row ? structuredClone(row) : null);
      },
      upsert: ({
        create,
      }: {
        create: { userId: string; rewardKey: string; amountP: bigint };
      }) => {
        const k = rkey(create.userId, create.rewardKey);
        if (!rewards.has(k)) {
          rewards.set(k, {
            id: `r${++n}`,
            ...create,
            earnedAt: new Date(),
            claimedAt: null,
            claimedVia: null,
            creditId: null,
          });
        }
        return Promise.resolve(rewards.get(k)!);
      },
      updateMany: ({
        where,
        data,
      }: {
        where: { id: string; claimedAt?: null };
        data: Partial<LearningReward>;
      }) => {
        // Only the conditions the query names, as the database would.
        const row = byId(where.id);
        const matches =
          row !== undefined &&
          (!('claimedAt' in where) || row.claimedAt === where.claimedAt);
        if (!matches) return Promise.resolve({ count: 0 });
        Object.assign(row, data);
        return Promise.resolve({ count: 1 });
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<LearningReward>;
      }) => Promise.resolve(Object.assign(byId(where.id)!, data)),
      findMany: ({ where }: { where: { userId: string } }) =>
        Promise.resolve(
          [...rewards.values()].filter((r) => r.userId === where.userId),
        ),
    },
    rewardedAdTicket: {
      updateMany: ({
        where,
        data,
      }: {
        where: { id: string; usedAt: null };
        data: { usedAt: Date };
      }) => {
        const t = tickets.get(where.id);
        if (!t || t.usedAt) return Promise.resolve({ count: 0 });
        t.usedAt = data.usedAt;
        return Promise.resolve({ count: 1 });
      },
    },
    wallet: {
      upsert: ({
        where,
        update,
        create,
      }: {
        where: { userId: string };
        update: { balanceP: { increment: bigint } };
        create: { balanceP: bigint };
      }) => {
        const had = wallets.get(where.userId);
        const balanceP =
          had === undefined ? create.balanceP : had + update.balanceP.increment;
        wallets.set(where.userId, balanceP);
        return Promise.resolve({ balanceP });
      },
    },
    walletCredit: {
      create: ({
        data,
      }: {
        data: { userId: string; kind: WalletCreditKind; amountP: bigint };
      }) => {
        credits.push(data);
        return Promise.resolve({ id: `c${credits.length}`, ...data });
      },
    },
    quizAttempt: {
      create: ({
        data,
      }: {
        data: { lessonId: string; score: number; passed: boolean };
      }) => {
        attempts.push(data);
        return Promise.resolve(data);
      },
      groupBy: () => Promise.resolve([]),
    },
    lessonProgress: {
      upsert: ({
        create,
      }: {
        create: { userId: string; lessonId: string };
      }) => {
        completed.add(`${create.userId}|${create.lessonId}`);
        return Promise.resolve(create);
      },
      findMany: ({ where }: { where: { userId: string } }) =>
        Promise.resolve(
          [...completed]
            .filter((k) => k.startsWith(`${where.userId}|`))
            .map((k) => ({ lessonId: k.split('|')[1] })),
        ),
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
      entered++;
      if (gate) await gate;
      return fn(prisma);
    },
  };
  // Holds transactions at the door, to line racing payers up.
  let gate: Promise<void> | null = null;
  let entered = 0;

  let handler: RewardHandler | null = null;
  const ticketSvc = {
    register: (_p: string, h: RewardHandler) => (handler = h),
    issue: (userId: string, purpose: string, rewardKey: string) => {
      const id = `t${++n}`.padEnd(32, '0');
      const expiresAt = new Date(Date.now() + 30 * 60_000);
      tickets.set(id, {
        id,
        userId,
        purpose,
        rewardKey,
        createdAt: new Date(),
        expiresAt,
        verifiedAt: null,
        transactionId: null,
        adUnit: null,
        usedAt: null,
      });
      return Promise.resolve({ ticket: id, expiresAt });
    },
    forClaim: (userId: string, ticket: string, rewardKey: string) => {
      const t = tickets.get(ticket);
      return Promise.resolve(
        t && t.userId === userId && t.rewardKey === rewardKey && !t.usedAt
          ? t
          : null,
      );
    },
  };
  const ads = { settings: () => Promise.resolve(settings) };
  const svc = new LearningRewardsService(
    prisma as never,
    ads as never,
    ticketSvc as never,
    catalog as never,
  );
  svc.onModuleInit();
  const achievements = { evaluate: jest.fn(() => Promise.resolve()) };
  const learn = new LearnService(
    prisma as never,
    achievements as never,
    svc,
    catalog as never,
  );
  return {
    svc,
    learn,
    tickets,
    wallets,
    credits,
    attempts,
    /** AdMob's confirmed callback, as RewardedTicketsService hands it over. */
    confirm: (id: string) => {
      const t = tickets.get(id)!;
      t.verifiedAt = new Date();
      return handler!(t);
    },
    set: (next: Partial<AppAdsSettings>) => {
      settings = { ...settings, ...next };
    },
    setRewards: (next: Partial<AppAdsSettings['rewards']>) => {
      settings = { ...settings, rewards: { ...settings.rewards, ...next } };
    },
    /** Closes the transaction door; the returned function opens it. */
    holdTransactions: () => {
      let open!: () => void;
      gate = new Promise<void>((r) => (open = r));
      entered = 0;
      return async (waitFor: number) => {
        for (let i = 0; entered < waitFor && i < 100; i++) {
          await new Promise((r) => setImmediate(r));
        }
        expect(entered).toBe(waitFor);
        open();
        gate = null;
      };
    },
  };
}

const LESSON = 'candles';
const RIGHT = QUIZZES[LESSON].map((q) => q.answer);
const WRONG = RIGHT.map((a, i) => (i === 0 ? (a + 1) % 4 : a));

describe('lessons from the catalog', () => {
  it('a lesson with no quiz has none to take, and completes once read', async () => {
    const w = world();
    await expect(w.learn.getQuiz('u1', 'reading')).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      w.learn.submitQuiz('u1', 'reading', []),
    ).rejects.toMatchObject({ status: 404 });
    expect(await w.learn.completeLesson('u1', 'reading')).toEqual({
      completedLessons: ['reading'],
    });
    // A lesson that isn't published (or doesn't exist) can't be completed.
    await expect(w.learn.completeLesson('u1', 'hidden')).rejects.toMatchObject({
      status: 400,
    });
  });

  it('counts the published lessons', async () => {
    const w = world();
    expect((await w.learn.getProgress('u1')).totalLessons).toBe(3);
  });
});

describe('Academy quizzes', () => {
  it('serves a quiz without its answers', async () => {
    const w = world();
    const quiz = await w.learn.getQuiz('u1', LESSON);
    expect(JSON.stringify(quiz.questions)).not.toContain('"answer"');
    expect(JSON.stringify(quiz.questions)).not.toContain('"why"');
    expect(quiz.bonus).toMatchObject({ amount: 10_000, state: 'available' });
    await expect(w.learn.getQuiz('u1', 'nope')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('a wrong answer earns nothing and keeps the answers hidden', async () => {
    const w = world();
    const r = await w.learn.submitQuiz('u1', LESSON, WRONG);
    expect(r.passed).toBe(false);
    expect(r.results[0]).toEqual({ correct: false });
    expect(JSON.stringify(r.results)).not.toContain('answer');
    expect(r.completedLessons).toEqual([]);
    expect(r.bonus.state).toBe('available');
  });

  it('a pass completes the lesson, explains the answers and earns the bonus', async () => {
    const w = world();
    const r = await w.learn.submitQuiz('u1', LESSON, RIGHT);
    expect(r.passed).toBe(true);
    expect(r.results[0]).toMatchObject({ correct: true, answer: RIGHT[0] });
    expect(r.completedLessons).toEqual([LESSON]);
    expect(r.bonus).toMatchObject({ amount: 10_000, state: 'earned' });
    // Earned, not paid: nothing in the wallet yet.
    expect(w.credits).toEqual([]);
  });

  it('refuses a short or out-of-range answer sheet', async () => {
    const w = world();
    await expect(
      w.learn.submitQuiz('u1', LESSON, RIGHT.slice(1)),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      w.learn.submitQuiz(
        'u1',
        LESSON,
        RIGHT.map(() => 9),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(w.attempts).toEqual([]);
  });

  it('keeps the amount it was earned at', async () => {
    const w = world();
    await w.learn.submitQuiz('u1', LESSON, RIGHT);
    w.setRewards({ lessonBonus: 50_000 });
    await w.learn.submitQuiz('u1', LESSON, RIGHT);
    expect((await w.svc.view('u1', LESSON)).amount).toBe(10_000);
    // Someone who passes now earns the new amount.
    await w.learn.submitQuiz('u2', LESSON, RIGHT);
    expect((await w.svc.view('u2', LESSON)).amount).toBe(50_000);
  });

  it('earns nothing while the bonus is ₹0', async () => {
    const w = world({ lessonBonus: 0 });
    const r = await w.learn.submitQuiz('u1', LESSON, RIGHT);
    expect(r.passed).toBe(true);
    expect(r.bonus.state).toBe('none');
    await expect(w.svc.claim('u1', LESSON, {})).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('claiming the bonus', () => {
  async function passed(w: ReturnType<typeof world>, user = 'u1') {
    await w.learn.submitQuiz(user, LESSON, RIGHT);
  }

  it('needs a pass first', async () => {
    const w = world();
    await expect(w.svc.ticket('u1', LESSON)).rejects.toMatchObject({
      status: 404,
    });
    await expect(w.svc.claim('u1', LESSON, {})).rejects.toMatchObject({
      status: 404,
    });
  });

  it('pays once after the ad (app-confirmed), into the cash balance', async () => {
    const w = world();
    await passed(w);
    const { ticket } = await w.svc.ticket('u1', LESSON);
    const first = await w.svc.claim('u1', LESSON, { ticket });
    expect(first).toEqual({
      state: 'claimed',
      amount: 10_000,
      balance: 1_010_000,
    });
    expect(w.wallets.get('u1')).toBe(START + 1_000_000n);
    expect(w.credits).toEqual([
      expect.objectContaining({
        userId: 'u1',
        kind: WalletCreditKind.LEARNING_BONUS,
        amountP: 1_000_000n,
      }),
    ]);
    expect(w.tickets.get(ticket)!.usedAt).not.toBeNull();
    // Again, with the same ticket or another: claimed, nothing more paid.
    expect(await w.svc.claim('u1', LESSON, { ticket })).toEqual({
      state: 'claimed',
      amount: 10_000,
    });
    await expect(w.svc.ticket('u1', LESSON)).rejects.toMatchObject({
      status: 400,
    });
    expect(w.credits).toHaveLength(1);
    expect((await w.svc.view('u1', LESSON)).state).toBe('claimed');
  });

  it('wants the ad when ads are on', async () => {
    const w = world({ noAdFallback: false });
    await passed(w);
    await expect(w.svc.claim('u1', LESSON, {})).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      w.svc.claim('u1', LESSON, { noAd: true }),
    ).rejects.toMatchObject({ status: 400 });
    expect(w.credits).toEqual([]);
  });

  it('pays without an ad when none could be shown, if allowed', async () => {
    const w = world({ noAdFallback: true });
    await passed(w);
    expect(await w.svc.claim('u1', LESSON, { noAd: true })).toMatchObject({
      state: 'claimed',
    });
    expect(w.credits).toHaveLength(1);
  });

  it('pays with one tap when ads are off', async () => {
    const w = world();
    w.set({ enabled: false });
    await passed(w);
    await expect(w.svc.ticket('u1', LESSON)).rejects.toMatchObject({
      status: 400,
    });
    expect(await w.svc.claim('u1', LESSON, {})).toMatchObject({
      state: 'claimed',
    });
    expect(w.credits).toHaveLength(1);
  });

  it('refuses someone else’s ticket, or another lesson’s', async () => {
    const w = world();
    await passed(w, 'u1');
    await passed(w, 'u2');
    const theirs = (await w.svc.ticket('u2', LESSON)).ticket;
    await expect(
      w.svc.claim('u1', LESSON, { ticket: theirs }),
    ).rejects.toMatchObject({ status: 400 });
    await w.learn.submitQuiz(
      'u1',
      'sr',
      QUIZZES.sr.map((q) => q.answer),
    );
    const other = (await w.svc.ticket('u1', 'sr')).ticket;
    await expect(
      w.svc.claim('u1', LESSON, { ticket: other }),
    ).rejects.toMatchObject({ status: 400 });
    expect(w.credits).toEqual([]);
  });

  it('refuses an expired ticket the app confirms', async () => {
    const w = world();
    await passed(w);
    const { ticket } = await w.svc.ticket('u1', LESSON);
    w.tickets.get(ticket)!.expiresAt = new Date(Date.now() - 1);
    await expect(w.svc.claim('u1', LESSON, { ticket })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('under server-side verification, waits for AdMob, then pays once', async () => {
    const w = world({ verify: 'ssv' });
    await passed(w);
    const { ticket, verify } = await w.svc.ticket('u1', LESSON);
    expect(verify).toBe('ssv');
    expect(await w.svc.claim('u1', LESSON, { ticket })).toEqual({
      state: 'pending',
      amount: 10_000,
    });
    expect(w.credits).toEqual([]);
    await w.confirm(ticket);
    expect(w.credits).toHaveLength(1);
    expect(await w.svc.claim('u1', LESSON, { ticket })).toEqual({
      state: 'claimed',
      amount: 10_000,
    });
    // AdMob retrying the callback pays nothing more.
    await w.confirm(ticket);
    expect(w.credits).toHaveLength(1);
  });

  it('pays once when the app and AdMob race', async () => {
    const w = world({ verify: 'app' });
    await passed(w);
    const { ticket } = await w.svc.ticket('u1', LESSON);
    const t = w.tickets.get(ticket)!;
    t.verifiedAt = new Date();
    // All three have read "unclaimed" before any of them pays.
    const release = w.holdTransactions();
    const all = Promise.all([
      w.svc.claim('u1', LESSON, { ticket }),
      w.confirm(ticket),
      w.svc.claim('u1', LESSON, { noAd: true }),
    ]);
    await release(3);
    const [byApp, , byNoAd] = await all;
    expect(w.credits).toHaveLength(1);
    expect(w.wallets.get('u1')).toBe(START + 1_000_000n);
    // Both claims say claimed; at most the winner reports a new balance.
    expect([byApp.state, byNoAd.state]).toEqual(['claimed', 'claimed']);
    const told = [byApp, byNoAd].filter((r) => r.balance !== undefined);
    expect(told.length).toBeLessThanOrEqual(1);
  });

  it('reports progress: the bonus on offer and each one earned', async () => {
    const w = world();
    await passed(w);
    expect(await w.svc.progress('u1')).toEqual({
      bonus: expect.objectContaining({ amount: 10_000, needsAd: true }),
      rewards: [{ lessonId: LESSON, amount: 10_000, claimed: false }],
    });
  });
});
