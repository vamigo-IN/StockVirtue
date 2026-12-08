/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call */
/**
 * LOCAL TEST (never staged): the daily trade summary's preferences API
 * (email + in-app), what the user JSON says, NotificationsService.createOnce
 * and a quiet notification, and GET /portfolio/pnl's exact window.
 */
import 'reflect-metadata';
import {
  ArgumentMetadata,
  BadRequestException,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { User } from '@prisma/client';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import {
  PortfolioController,
  parseWindow,
} from '../portfolio/portfolio.controller';
import { UpdatePrefsDto } from './dto/update-prefs.dto';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

Logger.overrideLogger(false);

const user = {
  id: 'u1',
  noticeVersion: '2026-11',
  adultConfirmedAt: new Date(),
} as never as User;

/** A user row as the database keeps it, with both channels. */
function stored(over: Partial<User> = {}) {
  return {
    id: 'u1',
    phone: null,
    emailAlias: 'u1@x.test',
    displayName: 'Asha',
    avatarUrl: null,
    tradeEmailsOptIn: false,
    tradeSummaryInApp: false,
    status: 'ACTIVE',
    passwordHash: 'x',
    emailVerified: true,
    createdAt: new Date('2026-06-01T10:00:00Z'),
    lastLoginAt: null,
    referralCode: 'SV-ABC123',
    referredById: null,
    ...over,
  } as unknown as User;
}

// ─── PATCH /notifications/preferences ─────────────────────────────────────

describe('PATCH /notifications/preferences', () => {
  function controller(gateOpen = true) {
    const row = stored();
    const prisma = {
      user: {
        update: jest.fn(async ({ data }: { data: Partial<User> }) => {
          Object.assign(row, data);
          return {
            tradeEmailsOptIn: row.tradeEmailsOptIn,
            tradeSummaryInApp: row.tradeSummaryInApp,
          };
        }),
      },
    };
    const gate = {
      assertOpen: jest.fn(() => {
        if (!gateOpen) {
          throw Object.assign(new Error('notice_required'), { status: 403 });
        }
      }),
    };
    const ctrl = new NotificationsController(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      gate as never,
    );
    return { ctrl, prisma, gate, row };
  }

  it('an installed app (1.4.x) sends only tradeEmails, and it works as before', async () => {
    const { ctrl, prisma } = controller();
    await expect(
      ctrl.setPreferences(user, { tradeEmails: true }),
    ).resolves.toEqual({ tradeEmails: true, tradeSummaryInApp: false });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { tradeEmailsOptIn: true },
      select: { tradeEmailsOptIn: true, tradeSummaryInApp: true },
    });
    await expect(
      ctrl.setPreferences(user, { tradeEmails: false }),
    ).resolves.toEqual({ tradeEmails: false, tradeSummaryInApp: false });
  });

  it('the in-app channel on its own, leaving email as it was', async () => {
    const { ctrl, prisma } = controller();
    await ctrl.setPreferences(user, { tradeEmails: true });
    await expect(
      ctrl.setPreferences(user, { tradeSummaryInApp: true }),
    ).resolves.toEqual({ tradeEmails: true, tradeSummaryInApp: true });
    expect(prisma.user.update.mock.calls[1][0].data).toEqual({
      tradeSummaryInApp: true,
    });
  });

  it('both at once, and the account field’s own name for email', async () => {
    const { ctrl, prisma } = controller();
    await expect(
      ctrl.setPreferences(user, {
        tradeEmailsOptIn: true,
        tradeSummaryInApp: true,
      }),
    ).resolves.toEqual({ tradeEmails: true, tradeSummaryInApp: true });
    expect(prisma.user.update.mock.calls[0][0].data).toEqual({
      tradeEmailsOptIn: true,
      tradeSummaryInApp: true,
    });
  });

  it('refuses an empty change and two email values that disagree', async () => {
    const { ctrl, prisma } = controller();
    await expect(ctrl.setPreferences(user, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      ctrl.setPreferences(user, { tradeEmails: true, tradeEmailsOptIn: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('while the notice gate is on: switching on is refused, switching off works', async () => {
    const { ctrl, prisma } = controller(false);
    await expect(
      ctrl.setPreferences(user, { tradeSummaryInApp: true }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      ctrl.setPreferences(user, {
        tradeEmails: false,
        tradeSummaryInApp: true,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(prisma.user.update).not.toHaveBeenCalled();
    await expect(
      ctrl.setPreferences(user, {
        tradeEmails: false,
        tradeSummaryInApp: false,
      }),
    ).resolves.toEqual({ tradeEmails: false, tradeSummaryInApp: false });
  });

  it('the API’s validation (whitelist, forbid unknown) takes old and new bodies', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const meta: ArgumentMetadata = { type: 'body', metatype: UpdatePrefsDto };
    await expect(pipe.transform({ tradeEmails: true }, meta)).resolves.toEqual({
      tradeEmails: true,
    });
    await expect(
      pipe.transform({ tradeSummaryInApp: false }, meta),
    ).resolves.toEqual({ tradeSummaryInApp: false });
    await expect(
      pipe.transform({ tradeEmailsOptIn: true, tradeSummaryInApp: true }, meta),
    ).resolves.toEqual({ tradeEmailsOptIn: true, tradeSummaryInApp: true });
    await expect(
      pipe.transform({ tradeSummaryInApp: 'yes' }, meta),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform({ tradeSummaryPush: true }, meta),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

// ─── The account JSON the app reads ───────────────────────────────────────

describe('the account JSON', () => {
  const users = {
    ensureReferralCode: async (u: User) => u,
    isProfileComplete: () => true,
  };
  const consent = { view: () => ({ needsNotice: false }) };

  it('GET /auth/me has both channels', async () => {
    const ctrl = new AuthController(
      {} as never,
      users as never,
      {} as never,
      consent as never,
    );
    const me = await ctrl.me(
      stored({ tradeEmailsOptIn: true, tradeSummaryInApp: false }),
    );
    expect(me).toMatchObject({
      tradeEmailsOptIn: true,
      tradeSummaryInApp: false,
    });
  });

  it('the sign-in answers too (AuthService.sanitize)', () => {
    const sanitize = (
      AuthService.prototype as unknown as {
        sanitize: (this: unknown, u: User) => Record<string, unknown>;
      }
    ).sanitize;
    const out = sanitize.call(
      { users, consent },
      stored({ tradeSummaryInApp: true }),
    );
    expect(out).toMatchObject({
      tradeEmailsOptIn: false,
      tradeSummaryInApp: true,
    });
  });
});

// ─── NotificationsService ─────────────────────────────────────────────────

describe('NotificationsService', () => {
  function service() {
    const rows: any[] = [];
    const prisma = {
      notification: {
        create: jest.fn(async ({ data }: any) => {
          if (
            data.dedupeKey &&
            rows.some((r) => r.dedupeKey === data.dedupeKey)
          ) {
            throw Object.assign(new Error('Unique constraint failed'), {
              code: 'P2002',
            });
          }
          const row = {
            id: `n${rows.length + 1}`,
            data: null,
            readAt: null,
            dedupeKey: null,
            createdAt: new Date(),
            ...data,
          };
          rows.push(row);
          return row;
        }),
      },
      deviceToken: {
        findMany: async () => [{ token: 'tok-1', platform: 'android' }],
      },
    };
    const sent: any[] = [];
    const firebase = {
      configured: true,
      messaging: () => ({ send: async (m: any) => sent.push(m) }),
    };
    const realtime = { emitToUser: jest.fn(async () => undefined) };
    const svc = new NotificationsService(
      firebase as never,
      prisma as never,
      realtime as never,
    );
    return { svc, rows, sent, realtime };
  }

  it('create(): inbox, open app and phone, as before', async () => {
    const { svc, rows, sent, realtime } = service();
    const n = await svc.create('u1', {
      kind: 'order',
      title: 'BUY filled',
      body: '10 @ ₹1,300',
      data: { orderId: 'o1' },
    });
    expect(n).toMatchObject({ id: 'n1', kind: 'order', read: false });
    expect(rows[0].dedupeKey).toBeNull();
    expect(realtime.emitToUser).toHaveBeenCalledWith('u1', 'notification', n);
    expect(sent).toHaveLength(1);
    expect(sent[0].data).toEqual({
      kind: 'order',
      notificationId: 'n1',
      orderId: 'o1',
    });
  });

  it('createOnce(): a second call with the key stores and sends nothing', async () => {
    const { svc, rows, sent, realtime } = service();
    const input = { kind: 'trade-summary', title: 'T', body: 'B' };
    await expect(svc.createOnce('u1', 'k1', input)).resolves.toMatchObject({
      id: 'n1',
    });
    await expect(svc.createOnce('u1', 'k1', input)).resolves.toBeNull();
    expect(rows).toHaveLength(1);
    expect(rows[0].dedupeKey).toBe('k1');
    expect(realtime.emitToUser).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
  });

  it('push: false reaches the inbox and an open app, not the phone', async () => {
    const { svc, rows, sent, realtime } = service();
    await svc.createOnce('u1', 'k2', {
      kind: 'trade-summary',
      title: 'T',
      body: 'B',
      push: false,
    });
    expect(rows).toHaveLength(1);
    expect(realtime.emitToUser).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(0);
  });

  it('a database error other than the key is not swallowed', async () => {
    const { svc } = service();
    const prisma = (svc as any).prisma;
    prisma.notification.create.mockRejectedValueOnce(
      Object.assign(new Error('down'), { code: 'P1001' }),
    );
    await expect(
      svc.createOnce('u1', 'k3', { title: 'T', body: 'B' }),
    ).rejects.toThrow('down');
  });
});

// ─── GET /portfolio/pnl?start&end ─────────────────────────────────────────

describe('GET /portfolio/pnl with an exact window', () => {
  it('parses two zoned ISO instants, start first', () => {
    expect(
      parseWindow('2026-11-30T10:30:00.000Z', '2026-12-01T10:30:00.000Z'),
    ).toEqual({
      start: new Date('2026-11-30T10:30:00.000Z'),
      end: new Date('2026-12-01T10:30:00.000Z'),
    });
    expect(
      parseWindow('2026-11-30T16:00:00+05:30', '2026-12-01T16:00+05:30'),
    ).toEqual({
      start: new Date('2026-11-30T10:30:00.000Z'),
      end: new Date('2026-12-01T10:30:00.000Z'),
    });
  });

  it.each([
    [undefined, '2026-12-01T10:30:00Z'],
    ['2026-11-30T10:30:00Z', undefined],
    ['2026-11-30', '2026-12-01'],
    ['2026-11-30T10:30:00', '2026-12-01T10:30:00'], // no zone
    ['2026-12-01T10:30:00Z', '2026-12-01T10:30:00Z'], // empty
    ['2026-12-01T10:30:00Z', '2026-11-30T10:30:00Z'], // backwards
    ['2026-13-45T99:99:00Z', '2026-12-01T10:30:00Z'], // not a date
  ])('refuses start=%s end=%s', (start, end) => {
    expect(() => parseWindow(start, end)).toThrow(BadRequestException);
  });

  it('the controller sends the window to the P&L, alone', () => {
    const getPnl = jest.fn(() => ({ period: 'window' }));
    const ctrl = new PortfolioController({ getPnl } as never, {} as never);
    void ctrl.pnl(
      user,
      undefined,
      undefined,
      undefined,
      '2026-11-30T10:30:00.000Z',
      '2026-12-01T10:30:00.000Z',
    );
    expect(getPnl).toHaveBeenCalledWith('u1', {
      start: new Date('2026-11-30T10:30:00.000Z'),
      end: new Date('2026-12-01T10:30:00.000Z'),
    });
    expect(
      () =>
        void ctrl.pnl(
          user,
          'today',
          undefined,
          undefined,
          '2026-11-30T10:30:00.000Z',
          '2026-12-01T10:30:00.000Z',
        ),
    ).toThrow(BadRequestException);
    // Without start/end it is the endpoint it was.
    void ctrl.pnl(user, 'today');
    expect(getPnl).toHaveBeenLastCalledWith('u1', {
      today: true,
      from: undefined,
      to: undefined,
    });
  });
});
