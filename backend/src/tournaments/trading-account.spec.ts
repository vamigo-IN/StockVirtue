import {
  BadRequestException,
  ForbiddenException,
  type ExecutionContext,
} from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import {
  ACCOUNT_GONE,
  assertSegmentAllowed,
  TRADING_CLOSED,
  TradingAccountGuard,
  type TradingAccount,
} from './trading-account';

const TOURNAMENT = '11111111-2222-3333-4444-555555555555';
const HOUR = 3_600_000;

type Req = {
  method: string;
  user?: { id: string };
  headers: Record<string, string>;
  header(name: string): string | undefined;
  tradingAccount?: TradingAccount;
};

function request(method: string, account?: string): Req {
  const headers: Record<string, string> = account
    ? { 'x-sv-account': account }
    : {};
  return {
    method,
    user: { id: 'person-1' },
    headers,
    header: (name) => headers[name.toLowerCase()],
  };
}

function ctx(req: Req): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function guardWith(entry: unknown) {
  const findUnique = jest
    .fn<Promise<unknown>, [unknown]>()
    .mockResolvedValue(entry);
  const prisma = {
    tournamentEntry: { findUnique },
  } as unknown as PrismaService;
  return { guard: new TradingAccountGuard(prisma), findUnique };
}

function entry(
  status: 'ACTIVE' | 'LEFT' | 'REMOVED',
  window: 'live' | 'upcoming' | 'ended' = 'live',
) {
  const now = Date.now();
  const startsAt =
    window === 'upcoming'
      ? now + HOUR
      : now - (window === 'ended' ? 3 : 1) * HOUR;
  const endsAt = window === 'ended' ? now - HOUR : startsAt + 2 * HOUR;
  return {
    accountId: 'account-9',
    status,
    tournament: {
      id: TOURNAMENT,
      name: 'TPL',
      status: 'ACTIVE',
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
      segments: ['EQUITY'],
    },
  };
}

describe('TradingAccountGuard', () => {
  it('leaves people on their own account without the header', async () => {
    for (const header of [undefined, 'main']) {
      const { guard, findUnique } = guardWith(null);
      const req = request('POST', header);
      await expect(guard.canActivate(ctx(req))).resolves.toBe(true);
      expect(req.tradingAccount).toEqual({
        userId: 'person-1',
        tournament: null,
      });
      expect(findUnique).not.toHaveBeenCalled();
    }
  });

  it('refuses a header that is not a tournament id', async () => {
    const { guard } = guardWith(null);
    await expect(
      guard.canActivate(ctx(request('GET', 'not-a-uuid'))),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('says the account is gone when they are not in it', async () => {
    const { guard } = guardWith(null);
    const err = await guard
      .canActivate(ctx(request('GET', TOURNAMENT)))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: ACCOUNT_GONE,
    });
  });

  it('swaps in the tournament account while it is live', async () => {
    const { guard, findUnique } = guardWith(entry('ACTIVE'));
    const req = request('POST', TOURNAMENT);
    await expect(guard.canActivate(ctx(req))).resolves.toBe(true);
    expect(findUnique.mock.calls[0][0]).toMatchObject({
      where: {
        tournamentId_userId: { tournamentId: TOURNAMENT, userId: 'person-1' },
      },
    });
    expect(req.tradingAccount).toEqual({
      userId: 'account-9',
      tournament: { id: TOURNAMENT, name: 'TPL', segments: ['EQUITY'] },
    });
  });

  it('allows reading but not trading once trading has closed', async () => {
    for (const e of [
      entry('ACTIVE', 'ended'),
      entry('ACTIVE', 'upcoming'),
      entry('LEFT'),
      entry('REMOVED'),
    ]) {
      const read = guardWith(e);
      const getReq = request('GET', TOURNAMENT);
      await expect(read.guard.canActivate(ctx(getReq))).resolves.toBe(true);
      expect(getReq.tradingAccount?.userId).toBe('account-9');

      const write = guardWith(e);
      const err = await write.guard
        .canActivate(ctx(request('POST', TOURNAMENT)))
        .catch((x: unknown) => x);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: TRADING_CLOSED,
      });
    }
  });
});

describe('assertSegmentAllowed', () => {
  const account: TradingAccount = {
    userId: 'account-9',
    tournament: { id: TOURNAMENT, name: 'TPL', segments: ['EQUITY', 'FNO'] },
  };

  it('lets the tournament’s markets through', () => {
    expect(() => assertSegmentAllowed(account, 'NSE')).not.toThrow();
    expect(() => assertSegmentAllowed(account, 'NFO')).not.toThrow();
  });

  it('refuses the others, naming what is allowed', () => {
    expect(() => assertSegmentAllowed(account, 'MCX')).toThrow(
      'TPL allows trading in Stocks (NSE, BSE) and Futures & options only.',
    );
  });

  it('never limits a person’s own account', () => {
    expect(() =>
      assertSegmentAllowed({ userId: 'p', tournament: null }, 'MCX'),
    ).not.toThrow();
  });
});
