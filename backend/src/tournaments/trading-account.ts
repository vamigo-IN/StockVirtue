import {
  BadRequestException,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { User } from '@prisma/client';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import {
  segmentOfExchange,
  segmentsText,
  tradingClosedReason,
} from './tournament-rules';

/**
 * Which account an order, portfolio or wallet request is for. The app sends
 * this header while someone trades in a hosted tournament (the tournament's
 * id); without it, or with "main", it's their own account as always.
 */
export const TRADING_ACCOUNT_HEADER = 'x-sv-account';

/** Error codes the app acts on (it leaves the tournament account). */
export const ACCOUNT_GONE = 'tournament_account_gone';
export const TRADING_CLOSED = 'tournament_trading_closed';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The account a trading request acts on. */
export interface TradingAccount {
  /** The users row the order engine works on. */
  userId: string;
  /** Set when it's a hosted tournament's account. */
  tournament: {
    id: string;
    name: string;
    segments: string[];
  } | null;
}

type TradingRequest = Request & {
  user?: User;
  tradingAccount?: TradingAccount;
};

/**
 * Runs after JwtAuthGuard on the order, portfolio and wallet routes. Reads
 * the header; for a tournament, checks the person is in it and swaps in the
 * tournament's account. Reads (GET) are always allowed, so results stay
 * visible after the end; anything else (placing, changing or cancelling an
 * order) only while the tournament is live and they're still in it.
 */
@Injectable()
export class TradingAccountGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<TradingRequest>();
    const user = req.user;
    if (!user) throw new UnauthorizedException();
    const raw = (req.header(TRADING_ACCOUNT_HEADER) ?? '').trim();
    if (!raw || raw === 'main') {
      req.tradingAccount = { userId: user.id, tournament: null };
      return true;
    }
    if (!UUID_RE.test(raw)) {
      throw new BadRequestException('Unknown trading account.');
    }
    const entry = await this.prisma.tournamentEntry.findUnique({
      where: { tournamentId_userId: { tournamentId: raw, userId: user.id } },
      select: {
        accountId: true,
        status: true,
        tournament: {
          select: {
            id: true,
            name: true,
            status: true,
            startsAt: true,
            endsAt: true,
            segments: true,
          },
        },
      },
    });
    if (!entry) {
      throw new ForbiddenException({
        message: "You're not in this tournament any more.",
        code: ACCOUNT_GONE,
      });
    }
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (write) {
      const closed = tradingClosedReason(entry.tournament, entry);
      if (closed) {
        throw new ForbiddenException({ message: closed, code: TRADING_CLOSED });
      }
    }
    req.tradingAccount = {
      userId: entry.accountId,
      tournament: {
        id: entry.tournament.id,
        name: entry.tournament.name,
        segments: entry.tournament.segments,
      },
    };
    return true;
  }
}

/**
 * A tournament account trades only what its tournament allows (the
 * organizer's choice of stocks, F&O, commodities, currency).
 */
export function assertSegmentAllowed(
  account: TradingAccount,
  exchange: string,
): void {
  const t = account.tournament;
  if (!t) return;
  const segment = segmentOfExchange(exchange);
  if (segment && t.segments.includes(segment)) return;
  throw new BadRequestException(
    `${t.name} allows trading in ${segmentsText(t.segments)} only.`,
  );
}

/** The account a trading route acts on (TradingAccountGuard must run). */
export const CurrentTradingAccount = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): TradingAccount => {
    const req = ctx.switchToHttp().getRequest<TradingRequest>();
    if (req.tradingAccount) return req.tradingAccount;
    if (!req.user) throw new UnauthorizedException();
    return { userId: req.user.id, tournament: null };
  },
);
