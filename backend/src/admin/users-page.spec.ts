import { BadRequestException } from '@nestjs/common';
import type { Request, Response } from 'express';

// firebase-admin is ESM-only under Jest; the controller never touches it here.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

import { AdminController } from './admin.controller';
import { MAX_CHOSEN, MAX_DELETE_ALL } from './admin-users.service';
import type { ReminderSend, UserRow } from './admin-users.service';
import { usersBody } from './admin-views';

// ─── The bulk-action handler ─────────────────────────────────────────────

function setup() {
  const auth = {
    verifySessionCookie: jest.fn(() => ({ aid: 'a1' })),
    findAdmin: jest.fn(() => Promise.resolve({ email: 'owner@example.com' })),
  };
  const audit = { log: jest.fn(() => Promise.resolve()) };
  const userAdmin = {
    remind: jest.fn<
      Promise<unknown>,
      [filter: unknown, chosen: string[] | null, by: string]
    >(),
    deleteEmpty: jest.fn<
      Promise<unknown>,
      [filter: unknown, chosen: string[] | null]
    >(),
    list: jest.fn<Promise<unknown>, [filter: unknown, page: number]>(),
  };
  const none = {} as never;
  const ctrl = new AdminController(
    auth as never,
    none,
    none,
    none,
    none,
    audit as never,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    userAdmin as never,
    none,
    none,
    none,
  );
  const req = {
    headers: { cookie: 'sv_admin=t' },
    ip: '127.0.0.1',
    adminId: 'a1',
  } as unknown as Request;
  const mocks = {
    redirect: jest.fn<void, [url: string]>(),
    status: jest.fn().mockReturnThis(),
    type: jest.fn().mockReturnThis(),
    setHeader: jest.fn<void, [name: string, value: string]>(),
    send: jest.fn<void, [body: string]>(),
  };
  const res = mocks as unknown as Response & typeof mocks;
  /** Where the handler sent the browser, as a parsed query. */
  const landed = () => {
    expect(mocks.redirect).toHaveBeenCalledTimes(1);
    const url = mocks.redirect.mock.calls[0][0];
    expect(url.startsWith('/admin/users?')).toBe(true);
    return new URLSearchParams(url.slice('/admin/users?'.length));
  };
  return { ctrl, req, res, userAdmin, audit, landed };
}

describe('POST /admin/users/bulk', () => {
  it('reminds the ticked accounts and keeps the filters on the way back', async () => {
    const { ctrl, req, res, userAdmin, audit, landed } = setup();
    userAdmin.remind.mockResolvedValueOnce({
      queued: 'signup-1-abcdef',
      matched: 2,
      reachable: 1,
      recent: 1,
    });
    await ctrl.usersBulk(
      req,
      {
        do: 'remind:ticked',
        ids: ['u1', 'u2'],
        stage: 'unverified',
        q: 'gmail',
        reminded: 'never',
      },
      res,
    );
    expect(userAdmin.remind).toHaveBeenCalledWith(
      { stage: 'unverified', q: 'gmail', reminded: 'never' },
      ['u1', 'u2'],
      'owner@example.com',
    );
    const back = landed();
    expect(back.get('stage')).toBe('unverified');
    expect(back.get('q')).toBe('gmail');
    expect(back.get('reminded')).toBe('never');
    expect(back.get('ok')).toBe('1');
    expect(back.get('msg')).toBe(
      'Sending 1 reminder email through the mail queue. 1 account had one in the last 24 hours and is skipped (one a day at most). The Reminders column counts them as they go.',
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'users.remind',
        target: 'unverified',
        adminEmail: 'owner@example.com',
        detail:
          '2 ticked: 1 to email, 1 reminded in the last day; send signup-1-abcdef',
      }),
    );
  });

  it('"email all matching" sends no ids', async () => {
    const { ctrl, req, res, userAdmin } = setup();
    userAdmin.remind.mockResolvedValueOnce({
      queued: 'signup-2-abcdef',
      matched: 40,
      reachable: 40,
      recent: 0,
    });
    await ctrl.usersBulk(
      req,
      { do: 'remind:all', ids: ['u1'], stage: 'incomplete' },
      res,
    );
    expect(userAdmin.remind.mock.calls[0][1]).toBeNull();
  });

  it('says so when nobody is left to email', async () => {
    const { ctrl, req, res, userAdmin, landed } = setup();
    userAdmin.remind.mockResolvedValueOnce({
      queued: null,
      matched: 2,
      reachable: 0,
      recent: 2,
    });
    await ctrl.usersBulk(req, { do: 'remind:all', stage: 'unverified' }, res);
    const back = landed();
    expect(back.get('ok')).toBe('0');
    expect(back.get('msg')).toMatch(/^Nobody to email\. 2 accounts had one/);
  });

  it('needs at least one tick, and at most a page of them', async () => {
    const { ctrl, req, res, userAdmin, landed } = setup();
    await ctrl.usersBulk(
      req,
      { do: 'remind:ticked', stage: 'unverified' },
      res,
    );
    expect(landed().get('msg')).toBe('Tick at least one account first.');

    const two = setup();
    const ids = Array.from({ length: MAX_CHOSEN + 1 }, (_, i) => `u${i}`);
    await two.ctrl.usersBulk(
      two.req,
      { do: 'delete:ticked', ids, stage: 'empty' },
      two.res,
    );
    expect(two.landed().get('msg')).toBe(
      `Tick at most ${MAX_CHOSEN} accounts at a time.`,
    );
    expect(userAdmin.remind).not.toHaveBeenCalled();
    expect(two.userAdmin.deleteEmpty).not.toHaveBeenCalled();
  });

  it('deletes the empty ones and says how many were kept', async () => {
    const { ctrl, req, res, userAdmin, audit, landed } = setup();
    userAdmin.deleteEmpty.mockResolvedValueOnce({ deleted: ['u1'], kept: 1 });
    await ctrl.usersBulk(
      req,
      { do: 'delete:ticked', ids: ['u1', 'u2'], stage: 'no-contact' },
      res,
    );
    expect(userAdmin.deleteEmpty).toHaveBeenCalledWith(
      { stage: 'no-contact', q: '', reminded: 'any' },
      ['u1', 'u2'],
    );
    const back = landed();
    expect(back.get('ok')).toBe('1');
    expect(back.get('msg')).toBe(
      'Deleted 1 empty account. 1 account kept: it holds a sign-in, trades, rooms, referrals or credits.',
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'users.delete-empty',
        detail: '2 ticked; kept 1; deleted u1',
      }),
    );
  });

  it('tells the admin to press again when "delete all" hit the cap', async () => {
    const { ctrl, req, res, userAdmin, landed } = setup();
    const ids = Array.from({ length: MAX_DELETE_ALL }, (_, i) => `u${i}`);
    userAdmin.deleteEmpty.mockResolvedValueOnce({ deleted: ids, kept: 0 });
    await ctrl.usersBulk(req, { do: 'delete:all', stage: 'empty' }, res);
    expect(userAdmin.deleteEmpty.mock.calls[0][1]).toBeNull();
    expect(landed().get('msg')).toMatch(
      /There are more: press Delete again\.$/,
    );
  });

  it('reports nothing deleted as a failure', async () => {
    const { ctrl, req, res, userAdmin, landed } = setup();
    userAdmin.deleteEmpty.mockResolvedValueOnce({ deleted: [], kept: 2 });
    await ctrl.usersBulk(
      req,
      { do: 'delete:ticked', ids: ['u1', 'u2'], stage: 'empty' },
      res,
    );
    const back = landed();
    expect(back.get('ok')).toBe('0');
    expect(back.get('msg')).toMatch(/^Nothing deleted/);
  });

  it('shows the reason a request was refused, and hides anything else', async () => {
    const { ctrl, req, res, userAdmin, landed } = setup();
    userAdmin.remind.mockRejectedValueOnce(
      new BadRequestException('Reminders are only for unfinished sign-ups.'),
    );
    await ctrl.usersBulk(req, { do: 'remind:all', stage: 'all' }, res);
    expect(landed().get('msg')).toBe(
      'Reminders are only for unfinished sign-ups.',
    );

    const two = setup();
    two.userAdmin.deleteEmpty.mockRejectedValueOnce(
      new Error('connection refused at 10.0.0.5'),
    );
    await two.ctrl.usersBulk(
      two.req,
      { do: 'delete:all', stage: 'empty' },
      two.res,
    );
    expect(two.landed().get('msg')).toBe('Something went wrong. Try again.');
  });

  it('ignores an unknown button', async () => {
    const { ctrl, req, res, userAdmin, landed } = setup();
    await ctrl.usersBulk(req, { do: 'drop:all', stage: 'empty' }, res);
    expect(landed().get('msg')).toBe('Choose an action.');
    expect(userAdmin.deleteEmpty).not.toHaveBeenCalled();
    expect(userAdmin.remind).not.toHaveBeenCalled();
  });
});

describe('GET /admin/users', () => {
  it('lists with the filters from the address and escapes the notice', async () => {
    const { ctrl, req, res, userAdmin } = setup();
    userAdmin.list.mockResolvedValueOnce(page({ stage: 'empty' }));
    await ctrl.users(req, res, {
      stage: 'empty',
      q: 'x',
      page: '3',
      msg: '<img src=x onerror=alert(1)>',
      ok: '1',
    });
    expect(userAdmin.list).toHaveBeenCalledWith(
      { stage: 'empty', q: 'x', reminded: 'any' },
      3,
    );
    const html = res.send.mock.calls[0][0];
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(res.setHeader.mock.calls).toContainEqual([
      'Cache-Control',
      'no-store, max-age=0',
    ]);
  });
});

// ─── The page ────────────────────────────────────────────────────────────

function row(patch: Partial<UserRow> = {}): UserRow {
  return {
    id: 'u1',
    displayName: 'Asha',
    phone: null,
    email: 'asha@example.com',
    emailVerified: false,
    status: 'ACTIVE',
    stage: 'unverified',
    signIn: ['password'],
    isStaff: false,
    referralCode: 'REF1',
    createdAt: '2026-12-01T00:00:00.000Z',
    lastLoginAt: null,
    eraseAfter: null,
    balance: 1_000_000,
    orderCount: 0,
    positionCount: 0,
    referralCount: 0,
    deletable: false,
    reminders: { count: 0, lastAt: null, lastStage: null, delivery: null },
    ...patch,
  };
}

function page(patch: Partial<Parameters<typeof usersBody>[0]> = {}) {
  return {
    stage: 'all' as const,
    q: '',
    reminded: 'any' as const,
    page: 1,
    pages: 1,
    total: 1,
    counts: {
      all: 120,
      unverified: 30,
      incomplete: 40,
      'no-contact': 9,
      empty: 4,
      deleted: 2,
    },
    rows: [row()],
    sends: [] as ReminderSend[],
    notice: null,
    ...patch,
  };
}

const ticks = (html: string): string[] =>
  html.match(/<input type="checkbox" name="ids"[^>]*>/g) ?? [];

describe('usersBody', () => {
  it('shows every filter with its count', () => {
    const html = usersBody(page());
    for (const label of [
      'Email not verified',
      'Profile unfinished',
      'No email or phone',
      'Nothing at all',
      'Deleted (locked)',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('href="/admin/users?stage=no-contact"');
    expect(html).toMatch(/Profile unfinished <span[^>]*>40<\/span>/);
  });

  it('has no ticks or actions on the All tab', () => {
    const html = usersBody(page());
    expect(ticks(html)).toHaveLength(0);
    expect(html).not.toContain('/admin/users/bulk');
    expect(html).not.toContain('Reminders:');
  });

  it('offers reminders on an unfinished-sign-up tab', () => {
    const html = usersBody(
      page({
        stage: 'unverified',
        q: '"><script>',
        reminded: 'never',
        rows: [
          row({
            id: 'u1',
            reminders: {
              count: 2,
              lastAt: '2026-12-06T08:30:00.000Z',
              lastStage: 'unverified',
              delivery: 'sent',
            },
          }),
          row({ id: 'u2' }),
        ],
      }),
    );
    expect(ticks(html)).toHaveLength(2);
    expect(ticks(html).some((t) => t.includes('disabled'))).toBe(false);
    expect(html).toContain('value="remind:ticked"');
    expect(html).toContain('value="remind:all"');
    expect(html).not.toContain('value="delete:');
    expect(html).toContain('Reminders:');
    expect(html).toContain('Not reminded yet');
    // The form carries the filters, escaped.
    expect(html).toContain(
      '<input type="hidden" name="stage" value="unverified" />',
    );
    expect(html).toContain(
      '<input type="hidden" name="reminded" value="never" />',
    );
    expect(html).not.toContain('"><script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
    // The reminder count, when and whether it arrived.
    expect(html).toContain('2×');
    expect(html).toContain('last 2026-12-06 14:00 IST');
    expect(html).toContain('delivered');
  });

  it('lets only empty accounts be ticked for deletion', () => {
    const html = usersBody(
      page({
        stage: 'no-contact',
        rows: [
          row({
            id: 'gone',
            email: null,
            stage: 'no-contact',
            deletable: true,
          }),
          row({
            id: 'keeps',
            email: null,
            stage: 'no-contact',
            deletable: false,
            orderCount: 3,
          }),
        ],
      }),
    );
    const [first, second] = ticks(html);
    expect(first).toContain('value="gone"');
    expect(first).not.toContain('disabled');
    expect(second).toContain('value="keeps"');
    expect(second).toContain('disabled');
    expect(html).toContain('EMPTY');
    expect(html).toContain('value="delete:ticked"');
    expect(html).toContain('value="delete:all"');
    expect(html).not.toContain('value="remind:');
  });

  it('turns "delete all" off when no account is empty', () => {
    const html = usersBody(
      page({
        stage: 'no-contact',
        counts: { ...page().counts, empty: 0 },
      }),
    );
    expect(html).toMatch(/value="delete:all"[^>]*disabled>/);
  });

  it('shows locked deleted accounts with their erase date, no ticks', () => {
    const html = usersBody(
      page({
        stage: 'deleted',
        rows: [
          row({
            status: 'DELETED',
            stage: 'deleted',
            email: null,
            eraseAfter: '2027-12-01T00:00:00.000Z',
          }),
        ],
      }),
    );
    expect(ticks(html)).toHaveLength(0);
    expect(html).toContain('erased 2027-12-01');
  });

  it('escapes what people typed into their profiles', () => {
    const html = usersBody(
      page({ rows: [row({ displayName: '<b onclick=x>Bad</b>' })] }),
    );
    expect(html).not.toContain('<b onclick=x>');
    expect(html).toContain('&lt;b onclick=x&gt;Bad&lt;/b&gt;');
  });

  it('lists recent sends with their counts', () => {
    const html = usersBody(
      page({
        sends: [
          {
            id: 'signup-1-abcdef',
            stage: 'incomplete',
            by: 'owner@example.com',
            scope: 'everyone matching',
            state: 'done',
            at: '2026-12-07T04:00:00.000Z',
            result: { sent: 12, skipped: 3, failed: 1 },
            error: null,
          },
        ],
      }),
    );
    expect(html).toContain('Recent reminder sends');
    expect(html).toContain('Finish your profile');
    expect(html).toMatch(/>12<\/td>\s*<td[^>]*>3<\/td>\s*<td[^>]*>1<\/td>/);
  });
});
