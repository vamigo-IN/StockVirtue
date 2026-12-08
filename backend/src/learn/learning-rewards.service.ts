import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import {
  LearningReward,
  RewardedAdTicket,
  WalletCreditKind,
} from '@prisma/client';
import {
  AppAdsSettings,
  RewardVerify,
  rewardNeedsAd,
} from '../app-ads/app-ads.config';
import { AppAdsService } from '../app-ads/app-ads.service';
import { RewardedTicketsService } from '../app-ads/rewarded-tickets.service';
import { paiseToRupees, rupeesToPaise } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { LESSON_QUIZZES } from './lesson-quizzes';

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

/**
 * Trading Academy bonuses (owner, 8 Dec 2026): pass a lesson's quick quiz
 * (graded on the server) to earn a bonus, claim it once after a rewarded ad,
 * and it lands in the cash balance as a LEARNING_BONUS wallet credit — so
 * it grows the balance but never a room's or the leaderboard's returns.
 */
@Injectable()
export class LearningRewardsService implements OnModuleInit {
  private readonly logger = new Logger(LearningRewardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ads: AppAdsService,
    private readonly tickets: RewardedTicketsService,
  ) {}

  onModuleInit(): void {
    // AdMob confirmed the ad (server-side verification): pay the bonus.
    this.tickets.register('lesson_bonus', (t) => this.payTicket(t));
  }

  private find(userId: string, lessonId: string) {
    return this.prisma.learningReward.findUnique({
      where: {
        userId_rewardKey: { userId, rewardKey: lessonRewardKey(lessonId) },
      },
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
    const [s, row] = await Promise.all([
      this.ads.settings(),
      this.find(userId, lessonId),
    ]);
    if (row) {
      return {
        ...this.base(s),
        amount: paiseToRupees(row.amountP),
        state: row.claimedAt ? 'claimed' : 'earned',
      };
    }
    const amount = s.rewards.lessonBonus;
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
    await this.prisma.learningReward.upsert({
      where: {
        userId_rewardKey: { userId, rewardKey: lessonRewardKey(lessonId) },
      },
      create: {
        userId,
        rewardKey: lessonRewardKey(lessonId),
        amountP: rupeesToPaise(s.rewards.lessonBonus),
      },
      // Earned once; the amount stays what it was when earned.
      update: {},
    });
  }

  private async unclaimed(
    userId: string,
    lessonId: string,
  ): Promise<LearningReward> {
    const row = await this.find(userId, lessonId);
    if (!row) {
      throw new NotFoundException('Pass this lesson’s quiz to earn its bonus.');
    }
    return row;
  }

  /** A ticket for the rewarded ad that claims this lesson's bonus. */
  async ticket(
    userId: string,
    lessonId: string,
  ): Promise<{ ticket: string; expiresAt: Date; verify: RewardVerify }> {
    const [s, row] = await Promise.all([
      this.ads.settings(),
      this.unclaimed(userId, lessonId),
    ]);
    if (row.claimedAt) {
      throw new BadRequestException('You’ve already claimed this bonus.');
    }
    if (!rewardNeedsAd(s)) {
      throw new BadRequestException(
        'This bonus doesn’t need an ad. Claim it directly.',
      );
    }
    const t = await this.tickets.issue(
      userId,
      'lesson_bonus',
      lessonRewardKey(lessonId),
    );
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
  async claim(
    userId: string,
    lessonId: string,
    body: { ticket?: string; noAd?: boolean },
  ): Promise<ClaimResult> {
    const [s, row] = await Promise.all([
      this.ads.settings(),
      this.unclaimed(userId, lessonId),
    ]);
    const amount = paiseToRupees(row.amountP);
    if (row.claimedAt) return { state: 'claimed', amount };
    if (!rewardNeedsAd(s)) return this.pay(row, 'no_ad', null);

    if (body.ticket) {
      const t = await this.tickets.forClaim(
        userId,
        body.ticket,
        lessonRewardKey(lessonId),
      );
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
    const lessonId = row.rewardKey.replace(/^lesson:/, '');
    const title = LESSON_QUIZZES[lessonId]?.title ?? lessonId;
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
      const wallet = await tx.wallet.upsert({
        where: { userId: row.userId },
        update: { balanceP: { increment: row.amountP } },
        create: {
          userId: row.userId,
          balanceP: STARTING_BALANCE_P + row.amountP,
        },
      });
      const credit = await tx.walletCredit.create({
        data: {
          userId: row.userId,
          kind: WalletCreditKind.LEARNING_BONUS,
          amountP: row.amountP,
          note: `Trading Academy bonus: ${title}`,
        },
      });
      await tx.learningReward.update({
        where: { id: row.id },
        data: { creditId: credit.id },
      });
      return wallet.balanceP;
    });
    if (balanceP === null) return { state: 'claimed', amount };
    this.logger.log(
      `[${row.userId}] Academy bonus ₹${amount} for ${lessonId} (${via})`,
    );
    return { state: 'claimed', amount, balance: paiseToRupees(balanceP) };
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
    const [earned, claimed, paid, via] = await Promise.all([
      this.prisma.learningReward.count(),
      this.prisma.learningReward.count({ where: { claimedAt: { not: null } } }),
      this.prisma.learningReward.aggregate({
        where: { claimedAt: { not: null } },
        _sum: { amountP: true },
      }),
      this.prisma.learningReward.groupBy({
        by: ['claimedVia'],
        where: { claimedAt: { not: null } },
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
