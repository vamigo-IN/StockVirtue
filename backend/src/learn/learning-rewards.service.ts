import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import {
  LearningReward,
  Prisma,
  RewardedAdTicket,
  WalletCreditKind,
} from '@prisma/client';
import {
  AppAdsSettings,
  RewardVerify,
  rewardNeedsAd,
} from '../app-ads/app-ads.config';
import { AppAdsService } from '../app-ads/app-ads.service';
import {
  RewardPurpose,
  RewardedTicketsService,
} from '../app-ads/rewarded-tickets.service';
import { paiseToRupees, rupeesToPaise } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { AcademyCatalogService } from './academy-catalog.service';

/** none: no bonus on offer; available: pass the quiz to earn it; earned: claim it; claimed: paid. */
export type BonusState = 'none' | 'available' | 'earned' | 'claimed';

export interface BonusView {
  /** Rupees: what was earned, or what passing would earn. */
  amount: number;
  state: BonusState;
  /** Claiming needs a rewarded ad. */
  needsAd: boolean;
  verify: RewardVerify;
  /** No ad available: claim anyway. */
  noAdFallback: boolean;
  /** A failed quiz can be retried at once after a rewarded ad. */
  retryWithAd: boolean;
}

export interface ClaimResult {
  /** pending: waiting for AdMob's callback (server-side verification). */
  state: 'claimed' | 'pending';
  amount: number;
  /** The cash balance after paying, when this call paid it. */
  balance?: number;
}

/** Starting balance of a wallet created on the spot (as at sign-up). */
const STARTING_BALANCE_P = 100_000_000n;

export function lessonRewardKey(lessonId: string): string {
  return `lesson:${lessonId}`;
}

/** The reward for passing a bonus quiz. */
export function quizRewardKey(quizId: string): string {
  return `quiz:${quizId}`;
}

/** A bonus quiz's top-three prize (paid when the quiz ends; no ad). */
export function quizPrizeKey(quizId: string): string {
  return `quiz:${quizId}:prize`;
}

/** A transaction client, for paying inside someone else's transaction. */
export type Tx = Prisma.TransactionClient;

/**
 * Trading Academy bonuses (owner, 8 Dec 2026): pass a lesson's quick quiz
 * (graded on the server) to earn a bonus, claim it once after a rewarded ad,
 * and it lands in the cash balance as a LEARNING_BONUS wallet credit — so
 * it grows the balance but never a room's or the leaderboard's returns.
 * Bonus quizzes pay the same way: their pass reward is claimed like a
 * lesson's bonus (key quiz:<id>), and their top-three prizes are paid
 * straight in when the quiz ends (key quiz:<id>:prize).
 */
@Injectable()
export class LearningRewardsService implements OnModuleInit {
  private readonly logger = new Logger(LearningRewardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ads: AppAdsService,
    private readonly tickets: RewardedTicketsService,
    private readonly catalog: AcademyCatalogService,
  ) {}

  onModuleInit(): void {
    // AdMob confirmed the ad (server-side verification): pay the bonus.
    this.tickets.register('lesson_bonus', (t) => this.payTicket(t));
    this.tickets.register('quiz_bonus', (t) => this.payTicket(t));
  }

  private find(userId: string, rewardKey: string) {
    return this.prisma.learningReward.findUnique({
      where: { userId_rewardKey: { userId, rewardKey } },
    });
  }

  private base(s: AppAdsSettings): Omit<BonusView, 'amount' | 'state'> {
    const needsAd = rewardNeedsAd(s);
    return {
      needsAd,
      verify: s.rewards.verify,
      noAdFallback: s.rewards.noAdFallback,
      retryWithAd: needsAd && s.rewards.retryWithAd,
    };
  }

  async view(userId: string, lessonId: string): Promise<BonusView> {
    return this.viewFor(
      userId,
      lessonRewardKey(lessonId),
      (s) => s.rewards.lessonBonus,
    );
  }

  /**
   * A reward's state for this person: what they earned, or [offer] (in
   * rupees) when they haven't earned it yet.
   */
  async viewFor(
    userId: string,
    rewardKey: string,
    offer: (s: AppAdsSettings) => number,
  ): Promise<BonusView> {
    const [s, row] = await Promise.all([
      this.ads.settings(),
      this.find(userId, rewardKey),
    ]);
    if (row) {
      return {
        ...this.base(s),
        amount: paiseToRupees(row.amountP),
        state: row.claimedAt ? 'claimed' : 'earned',
      };
    }
    const amount = offer(s);
    return {
      ...this.base(s),
      amount,
      state: amount > 0 ? 'available' : 'none',
    };
  }

  /** The person passed the lesson's quiz (server-graded): the bonus is theirs to claim. */
  async earn(userId: string, lessonId: string): Promise<void> {
    const s = await this.ads.settings();
    if (s.rewards.lessonBonus <= 0) return;
    await this.earnFor(
      userId,
      lessonRewardKey(lessonId),
      rupeesToPaise(s.rewards.lessonBonus),
    );
  }

  /** Earned once; the amount stays what it was when earned. */
  async earnFor(
    userId: string,
    rewardKey: string,
    amountP: bigint,
  ): Promise<void> {
    if (amountP <= 0n) return;
    await this.prisma.learningReward.upsert({
      where: { userId_rewardKey: { userId, rewardKey } },
      create: { userId, rewardKey, amountP },
      update: {},
    });
  }

  private async unclaimed(
    userId: string,
    rewardKey: string,
  ): Promise<LearningReward> {
    const row = await this.find(userId, rewardKey);
    if (!row) {
      throw new NotFoundException(
        rewardKey.startsWith('quiz:')
          ? 'Pass this quiz to earn its reward.'
          : 'Pass this lesson’s quiz to earn its bonus.',
      );
    }
    return row;
  }

  /** A ticket for the rewarded ad that claims this lesson's bonus. */
  ticket(
    userId: string,
    lessonId: string,
  ): Promise<{ ticket: string; expiresAt: Date; verify: RewardVerify }> {
    return this.ticketFor(userId, lessonRewardKey(lessonId), 'lesson_bonus');
  }

  /** A ticket for the rewarded ad that claims the reward [rewardKey]. */
  async ticketFor(
    userId: string,
    rewardKey: string,
    purpose: RewardPurpose,
  ): Promise<{ ticket: string; expiresAt: Date; verify: RewardVerify }> {
    const [s, row] = await Promise.all([
      this.ads.settings(),
      this.unclaimed(userId, rewardKey),
    ]);
    if (row.claimedAt) {
      throw new BadRequestException('You’ve already claimed this bonus.');
    }
    if (!rewardNeedsAd(s)) {
      throw new BadRequestException(
        'This bonus doesn’t need an ad. Claim it directly.',
      );
    }
    const t = await this.tickets.issue(userId, purpose, rewardKey);
    return {
      ticket: t.ticket,
      expiresAt: t.expiresAt,
      verify: s.rewards.verify,
    };
  }

  /**
   * Claims the bonus. With ads on, the app sends the ticket of the ad it
   * showed; under server-side verification the bonus is paid when AdMob's
   * callback arrives, and until then this answers "pending". `noAd` claims
   * when no ad could be shown, if the admin allows that. Claiming twice is
   * harmless: the second call just reports it claimed.
   */
  claim(
    userId: string,
    lessonId: string,
    body: { ticket?: string; noAd?: boolean },
  ): Promise<ClaimResult> {
    return this.claimFor(userId, lessonRewardKey(lessonId), body);
  }

  /** claim() for any reward: a lesson's bonus or a bonus quiz's reward. */
  async claimFor(
    userId: string,
    rewardKey: string,
    body: { ticket?: string; noAd?: boolean },
  ): Promise<ClaimResult> {
    const [s, row] = await Promise.all([
      this.ads.settings(),
      this.unclaimed(userId, rewardKey),
    ]);
    const amount = paiseToRupees(row.amountP);
    if (row.claimedAt) return { state: 'claimed', amount };
    if (!rewardNeedsAd(s)) return this.pay(row, 'no_ad', null);

    if (body.ticket) {
      const t = await this.tickets.forClaim(userId, body.ticket, rewardKey);
      if (!t) {
        throw new BadRequestException(
          'That ad can’t be used for this bonus. Watch it again to claim.',
        );
      }
      if (t.verifiedAt) return this.pay(row, 'ssv', t.id);
      if (s.rewards.verify === 'ssv') return { state: 'pending', amount };
      if (t.expiresAt.getTime() < Date.now()) {
        throw new BadRequestException(
          'That ad has expired. Watch it again to claim.',
        );
      }
      return this.pay(row, 'app', t.id);
    }
    if (body.noAd && s.rewards.noAdFallback)
      return this.pay(row, 'no_ad', null);
    throw new BadRequestException('Watch the ad to claim your bonus.');
  }

  /** AdMob confirmed the ad for this ticket. */
  private async payTicket(t: RewardedAdTicket): Promise<void> {
    const row = await this.prisma.learningReward.findUnique({
      where: { userId_rewardKey: { userId: t.userId, rewardKey: t.rewardKey } },
    });
    if (!row || row.claimedAt) {
      await this.prisma.rewardedAdTicket.updateMany({
        where: { id: t.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      return;
    }
    await this.pay(row, 'ssv', t.id);
  }

  /**
   * Pays once: the guarded update lets exactly one caller through (the
   * app's claim and AdMob's callback can race); the wallet credit, its
   * ledger row and the ticket go in the same transaction.
   */
  private async pay(
    row: LearningReward,
    via: 'ssv' | 'app' | 'no_ad',
    ticketId: string | null,
  ): Promise<ClaimResult> {
    const amount = paiseToRupees(row.amountP);
    const note = await this.noteFor(row.rewardKey);
    const now = new Date();
    const balanceP = await this.prisma.$transaction(async (tx) => {
      if (ticketId) {
        await tx.rewardedAdTicket.updateMany({
          where: { id: ticketId, usedAt: null },
          data: { usedAt: now },
        });
      }
      const claim = await tx.learningReward.updateMany({
        where: { id: row.id, claimedAt: null },
        data: { claimedAt: now, claimedVia: via },
      });
      if (claim.count === 0) return null;
      const paid = await this.credit(tx, row.userId, row.amountP, note);
      await tx.learningReward.update({
        where: { id: row.id },
        data: { creditId: paid.creditId },
      });
      return paid.balanceP;
    });
    if (balanceP === null) return { state: 'claimed', amount };
    this.logger.log(
      `[${row.userId}] Academy bonus ₹${amount} for ${row.rewardKey} (${via})`,
    );
    return { state: 'claimed', amount, balance: paiseToRupees(balanceP) };
  }

  /** The wallet note for a reward: what it was for. */
  private async noteFor(rewardKey: string): Promise<string> {
    if (rewardKey.startsWith('quiz:')) {
      const id = rewardKey.split(':')[1];
      const quiz = await this.prisma.bonusQuiz.findUnique({
        where: { id },
        select: { title: true },
      });
      return `Bonus quiz reward: ${quiz?.title ?? 'a bonus quiz'}`;
    }
    const lessonId = rewardKey.replace(/^lesson:/, '');
    const title = (await this.catalog.lessonTitle(lessonId)) ?? lessonId;
    return `Trading Academy bonus: ${title}`;
  }

  /**
   * Adds [amountP] to the cash balance as a LEARNING_BONUS credit (a wallet
   * made on the spot starts as at sign-up). Inside the caller's transaction.
   */
  private async credit(
    tx: Tx,
    userId: string,
    amountP: bigint,
    note: string,
  ): Promise<{ creditId: string; balanceP: bigint }> {
    const wallet = await tx.wallet.upsert({
      where: { userId },
      update: { balanceP: { increment: amountP } },
      create: { userId, balanceP: STARTING_BALANCE_P + amountP },
    });
    const credit = await tx.walletCredit.create({
      data: {
        userId,
        kind: WalletCreditKind.LEARNING_BONUS,
        amountP,
        note,
      },
    });
    return { creditId: credit.id, balanceP: wallet.balanceP };
  }

  /**
   * Pays a bonus quiz prize straight into the cash balance, inside the
   * quiz's settling transaction. The reward row's unique key means a prize
   * can't be paid twice: a second try throws and rolls the whole thing back.
   */
  async payPrize(
    tx: Tx,
    input: { userId: string; quizId: string; amountP: bigint; note: string },
  ): Promise<void> {
    const now = new Date();
    const reward = await tx.learningReward.create({
      data: {
        userId: input.userId,
        rewardKey: quizPrizeKey(input.quizId),
        amountP: input.amountP,
        claimedAt: now,
        claimedVia: 'prize',
      },
    });
    const paid = await this.credit(tx, input.userId, input.amountP, input.note);
    await tx.learningReward.update({
      where: { id: reward.id },
      data: { creditId: paid.creditId },
    });
  }

  /** For GET /learn/progress: the bonus on offer, and each one earned. */
  async progress(userId: string): Promise<{
    bonus: Omit<BonusView, 'state'>;
    rewards: { lessonId: string; amount: number; claimed: boolean }[];
  }> {
    const [s, rows] = await Promise.all([
      this.ads.settings(),
      this.prisma.learningReward.findMany({
        where: { userId, rewardKey: { startsWith: 'lesson:' } },
        orderBy: { earnedAt: 'asc' },
      }),
    ]);
    return {
      bonus: { ...this.base(s), amount: s.rewards.lessonBonus },
      rewards: rows.map((r) => ({
        lessonId: r.rewardKey.replace(/^lesson:/, ''),
        amount: paiseToRupees(r.amountP),
        claimed: r.claimedAt !== null,
      })),
    };
  }

  /** Admin console: bonuses earned and paid, and how the ads were confirmed. */
  async adminStats(): Promise<{
    earned: number;
    claimed: number;
    paidRupees: number;
    via: Record<string, number>;
  }> {
    // Bonus quiz prizes involve no ad: left out.
    const notPrize = { NOT: { rewardKey: { endsWith: ':prize' } } };
    const [earned, claimed, paid, via] = await Promise.all([
      this.prisma.learningReward.count({ where: notPrize }),
      this.prisma.learningReward.count({
        where: { ...notPrize, claimedAt: { not: null } },
      }),
      this.prisma.learningReward.aggregate({
        where: { ...notPrize, claimedAt: { not: null } },
        _sum: { amountP: true },
      }),
      this.prisma.learningReward.groupBy({
        by: ['claimedVia'],
        where: { ...notPrize, claimedAt: { not: null } },
        _count: { _all: true },
      }),
    ]);
    return {
      earned,
      claimed,
      paidRupees: paiseToRupees(paid._sum.amountP ?? 0n),
      via: Object.fromEntries(
        via.map((v) => [v.claimedVia ?? 'unknown', v._count._all]),
      ),
    };
  }
}
