import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma, RewardedAdTicket } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdmobKeysService,
  readSsvParams,
  splitSignedQuery,
  ssvSignatureValid,
} from './admob-ssv';

/** What a rewarded ad can be watched for. */
export type RewardPurpose = 'lesson_bonus' | 'quiz_bonus' | 'challenge_bonus';

/** Pays out a ticket AdMob confirmed; marks the ticket used as it does. */
export type RewardHandler = (ticket: RewardedAdTicket) => Promise<void>;

/** A ticket covers one ad watched soon after it was issued. */
export const TICKET_TTL_MS = 30 * 60_000;
/** Tickets one person can take in an hour (each is one ad shown). */
export const TICKETS_PER_HOUR = 30;

export interface SsvOutcome {
  /** 200 tells AdMob it was handled; anything else, AdMob retries. */
  status: number;
  result: string;
}

/**
 * Rewarded-ad tickets: the server issues one before the app shows an ad (the
 * ticket id goes to AdMob as custom_data, the user id as user_id), and
 * AdMob's signed server-side verification callback confirms it. Each kind of
 * reward registers a handler that pays it out.
 */
@Injectable()
export class RewardedTicketsService {
  private readonly logger = new Logger(RewardedTicketsService.name);
  private readonly handlers = new Map<string, RewardHandler>();
  private last: { at: Date; status: number; result: string } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly keys: AdmobKeysService,
  ) {}

  register(purpose: RewardPurpose, handler: RewardHandler): void {
    this.handlers.set(purpose, handler);
  }

  async issue(
    userId: string,
    purpose: RewardPurpose,
    rewardKey: string,
  ): Promise<{ ticket: string; expiresAt: Date }> {
    const now = Date.now();
    // Tidy as we go: this person's tickets that ran out over a day ago.
    await this.prisma.rewardedAdTicket.deleteMany({
      where: { userId, expiresAt: { lt: new Date(now - 24 * 60 * 60_000) } },
    });
    const recent = await this.prisma.rewardedAdTicket.count({
      where: { userId, createdAt: { gte: new Date(now - 60 * 60_000) } },
    });
    if (recent >= TICKETS_PER_HOUR) {
      throw new HttpException(
        'That’s a lot of ads in one hour. Try again a little later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const ticket = randomBytes(16).toString('hex');
    const expiresAt = new Date(now + TICKET_TTL_MS);
    await this.prisma.rewardedAdTicket.create({
      data: { id: ticket, userId, purpose, rewardKey, expiresAt },
    });
    return { ticket, expiresAt };
  }

  /** A ticket the app sends with a claim: this person's, for this reward, unused. */
  async forClaim(
    userId: string,
    ticket: string,
    rewardKey: string,
  ): Promise<RewardedAdTicket | null> {
    const row = await this.prisma.rewardedAdTicket.findUnique({
      where: { id: ticket },
    });
    if (!row || row.userId !== userId || row.rewardKey !== rewardKey) {
      return null;
    }
    return row.usedAt ? null : row;
  }

  /** The last callback since the API started (admin page: "is SSV set up?"). */
  lastCallback(): { at: Date; status: number; result: string } | null {
    return this.last;
  }

  async stats(): Promise<{ issued: number; verified: number; paid: number }> {
    const since = new Date(Date.now() - 24 * 60 * 60_000);
    const [issued, verified, paid] = await Promise.all([
      this.prisma.rewardedAdTicket.count({
        where: { createdAt: { gte: since } },
      }),
      this.prisma.rewardedAdTicket.count({
        where: { verifiedAt: { gte: since } },
      }),
      this.prisma.rewardedAdTicket.count({ where: { usedAt: { gte: since } } }),
    ]);
    return { issued, verified, paid };
  }

  /**
   * AdMob's callback, given the raw query string exactly as it arrived.
   * Idempotent: a repeat (AdMob retries until it gets a 200) pays nothing
   * twice.
   */
  async handleCallback(rawQuery: string): Promise<SsvOutcome> {
    const signed = splitSignedQuery(rawQuery);
    if (!signed) return this.done(400, 'not a signed AdMob callback');
    const key = await this.keys.key(signed.keyId);
    if (!key) return this.done(400, `unknown key ${signed.keyId}`);
    if (!ssvSignatureValid(signed.message, signed.signature, key)) {
      return this.done(403, 'signature does not match');
    }
    const p = readSsvParams(rawQuery);
    // AdMob's own test callback carries no custom data: signed, nothing to pay.
    if (!p.customData) return this.done(200, 'verified (no ticket)');

    const ticket = await this.prisma.rewardedAdTicket.findUnique({
      where: { id: p.customData },
    });
    if (!ticket) return this.done(200, 'verified, unknown ticket');
    if (p.userId && p.userId !== ticket.userId) {
      this.logger.warn(`SSV for ticket ${ticket.id} names another user`);
      return this.done(200, 'verified, user does not match the ticket');
    }
    if (ticket.usedAt) return this.done(200, 'verified, already paid');

    let verifiedAt = ticket.verifiedAt;
    if (!verifiedAt) {
      verifiedAt = new Date();
      try {
        await this.prisma.rewardedAdTicket.updateMany({
          where: { id: ticket.id, verifiedAt: null },
          data: {
            verifiedAt,
            transactionId: p.transactionId?.slice(0, 128) ?? null,
            adUnit: p.adUnit?.slice(0, 64) ?? null,
          },
        });
      } catch (err) {
        // The same reward event already confirmed another ticket.
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          return this.done(200, 'verified, transaction already counted');
        }
        throw err;
      }
    }

    const handler = this.handlers.get(ticket.purpose);
    if (!handler)
      return this.done(200, `verified, nothing pays "${ticket.purpose}"`);
    try {
      await handler({ ...ticket, verifiedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`SSV payout for ticket ${ticket.id} failed: ${msg}`);
      // AdMob retries a non-200; the next try pays it.
      return this.done(500, 'verified, payout failed');
    }
    return this.done(200, 'verified and paid');
  }

  private done(status: number, result: string): SsvOutcome {
    this.last = { at: new Date(), status, result };
    if (status >= 400)
      this.logger.warn(`AdMob SSV callback: ${status} ${result}`);
    return { status, result };
  }
}
