import { Logger } from '@nestjs/common';
import { SecretBox } from '../common/secret-box';
import { MailAccountState } from './mail-account-state';
import {
  EMPTY_MAIL_DOC,
  MailAccount,
  NO_LIMITS,
  NoMailAccountFree,
  UNREADABLE_PASSWORD,
  envDefaultAccount,
  mailAccountFromForm,
  mailGroupOf,
  mailPickOrder,
  mergeMailAccounts,
  numberedSmtpAccounts,
  parseMailAccountsDoc,
  readSmtpFailure,
  sendingKind,
  withEnvEntries,
} from './mail-accounts';
import {
  MailAccountRefused,
  MailAccountsService,
  StaleMailAccounts,
} from './mail-accounts.service';
import { MailTransport, isPermanentSmtpError } from './mail-transport';

const FROM = 'StockVirtue <no-reply@stockvirtue.com>';

function account(id: string, over: Partial<MailAccount> = {}): MailAccount {
  const smtp = {
    host: `smtp.${id}.test`,
    port: 587,
    secure: false,
    user: `${id}@stockvirtue.com`,
    pass: 'pw',
    from: FROM,
  };
  return {
    id,
    label: id.toUpperCase(),
    source: 'admin',
    slot: null,
    enabled: true,
    limits: NO_LIMITS,
    groups: ['codes', 'account', 'updates', 'team'],
    server: { ...smtp, pass: undefined } as never,
    smtp,
    problem: null,
    ...over,
  };
}

describe('mail accounts: the .env sets', () => {
  it('reads numbered sets, with their defaults and what each still needs', () => {
    const env = {
      SMTP_HOST1: 'smtp.one.test',
      SMTP_USER1: 'one@x.test',
      SMTP_PASS1: ' secret ',
      SMTP_PORT1: '465',
      SMTP_SECURE1: 'true',
      SMTP_HOST3: 'smtp.three.test',
      SMTP_HOST0: 'ignored',
      SMTP_USER4: '   ',
    };
    const sets = numberedSmtpAccounts(env, FROM);
    expect(sets.map((s) => s.slot)).toEqual([1, 3]);
    expect(sets[0].smtp).toEqual({
      host: 'smtp.one.test',
      port: 465,
      secure: true,
      user: 'one@x.test',
      pass: ' secret ',
      from: FROM,
    });
    expect(sets[1].smtp).toBeNull();
    expect(sets[1].missing).toEqual(['SMTP_USER3', 'SMTP_PASS3']);
  });

  it('keeps the default .env account as it is, and none when nothing is set', () => {
    const base = { host: '', port: 587, secure: false, user: '', pass: '', from: FROM };
    expect(envDefaultAccount(base)).toBeNull();
    expect(envDefaultAccount({ ...base, host: 'h' })?.missing).toEqual([
      'SMTP_USER',
      'SMTP_PASS',
    ]);
    const full = envDefaultAccount({ ...base, host: 'h', user: 'u', pass: 'p' });
    expect(full?.smtp?.host).toBe('h');
  });
});

describe('mail accounts: the list', () => {
  const box = new SecretBox('k'.repeat(40));
  const open = (s: string) => box.open(s, 'mail-account');
  const env = [
    envDefaultAccount({
      host: 'smtp.env.test',
      port: 587,
      secure: false,
      user: 'env@x.test',
      pass: 'p',
      from: FROM,
    })!,
    ...numberedSmtpAccounts({ SMTP_HOST1: 'smtp.one.test' }, FROM),
  ];

  it('with nothing saved, the .env account is the only one, sending everything', () => {
    const list = mergeMailAccounts(EMPTY_MAIL_DOC, env.slice(0, 1), open, FROM);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: 'env-0',
      source: 'env',
      enabled: true,
      limits: NO_LIMITS,
      groups: ['codes', 'account', 'updates', 'team'],
      problem: null,
    });
    expect(list[0].smtp?.pass).toBe('p');
  });

  it('merges saved entries, opens passwords, and says what is wrong', () => {
    const doc = parseMailAccountsDoc({
      strategy: 'least-used',
      accounts: [
        {
          id: 'b6f1c7a4-0000-4000-8000-000000000001',
          label: 'Zoho',
          enabled: true,
          limits: { perMinute: 5, perHour: null, perDay: 300 },
          groups: ['updates', 'nonsense'],
          smtp: {
            host: 'smtp.zoho.test',
            port: 465,
            secure: true,
            user: 'z@x.test',
            passSealed: box.seal('zoho-pw', 'mail-account'),
            from: '',
          },
        },
        { id: 'env-0', label: 'Main', enabled: false, groups: ['codes'] },
        {
          id: 'b6f1c7a4-0000-4000-8000-000000000002',
          label: 'Broken',
          smtp: { host: 'h', port: 1, secure: false, user: 'u', passSealed: 'junk', from: '' },
        },
        { id: 'b6f1c7a4-0000-4000-8000-000000000001', label: 'dup' },
        { label: 'no id' },
      ],
    });
    expect(doc.strategy).toBe('least-used');
    const list = mergeMailAccounts(doc, env, open, FROM);
    expect(list.map((a) => a.label)).toEqual([
      'Zoho',
      'Main',
      'Broken',
      'Server .env set 1',
    ]);
    expect(list[0].groups).toEqual(['updates']);
    expect(list[0].limits).toEqual({ perMinute: 5, perHour: null, perDay: 300 });
    expect(list[0].smtp).toMatchObject({ pass: 'zoho-pw', from: FROM, secure: true });
    expect(list[1]).toMatchObject({ enabled: false, source: 'env' });
    expect(list[2]).toMatchObject({ smtp: null, problem: UNREADABLE_PASSWORD });
    expect(list[3]).toMatchObject({ smtp: null, source: 'env', slot: 1 });
    expect(list[3].problem).toContain('SMTP_USER1');
    // A saved password never shows in what the console is given.
    expect(JSON.stringify(list[0].server)).not.toContain('zoho-pw');
  });

  it('a .env account saved but gone from the .env says so', () => {
    const doc = parseMailAccountsDoc({
      accounts: [{ id: 'env-7', label: 'Old', enabled: true }],
    });
    const [old] = mergeMailAccounts(doc, [], open, FROM);
    expect(old.smtp).toBeNull();
    expect(old.problem).toContain('SMTP_HOST7');
  });

  it('adds an entry for every .env account before a change', () => {
    const doc = withEnvEntries(EMPTY_MAIL_DOC, env);
    expect(doc.accounts.map((a) => a.id)).toEqual(['env-0', 'env-1']);
    expect(withEnvEntries(doc, env)).toBe(doc);
  });
});

describe('mail accounts: the order to try them', () => {
  const a = account('a');
  const b = account('b');
  const c = account('c');
  const plan = (o: Partial<Parameters<typeof mailPickOrder>[0]> = {}) =>
    mailPickOrder({
      accounts: [a, b, c],
      group: 'codes',
      strategy: 'failover',
      sentToday: () => 0,
      turn: 0,
      resting: () => false,
      ...o,
    });
  const ids = (list: MailAccount[]) => list.map((x) => x.id);

  it('in order, resting accounts last', () => {
    expect(ids(plan().order)).toEqual(['a', 'b', 'c']);
    const p = plan({ resting: (id) => id === 'a' });
    expect(ids(p.order)).toEqual(['b', 'c']);
    expect(ids(p.resting)).toEqual(['a']);
  });

  it('taking turns', () => {
    expect(ids(plan({ strategy: 'round-robin', turn: 1 }).order)).toEqual(['b', 'c', 'a']);
    expect(ids(plan({ strategy: 'round-robin', turn: 5 }).order)).toEqual(['c', 'a', 'b']);
  });

  it('least used today, ties in list order', () => {
    const sent: Record<string, number> = { a: 9, b: 2, c: 2 };
    expect(ids(plan({ strategy: 'least-used', sentToday: (id) => sent[id] }).order)).toEqual([
      'b',
      'c',
      'a',
    ]);
  });

  it('only the accounts set to send the kind, else any active one', () => {
    const codesOnly = account('d', { groups: ['codes'] });
    const updates = account('e', { groups: ['updates'] });
    const p = mailPickOrder({
      accounts: [updates, codesOnly],
      group: 'codes',
      strategy: 'failover',
      sentToday: () => 0,
      turn: 0,
      resting: () => false,
    });
    expect(ids(p.order)).toEqual(['d']);
    expect(p.anyAccount).toBe(false);
    const team = mailPickOrder({
      accounts: [updates, codesOnly],
      group: 'team',
      strategy: 'failover',
      sentToday: () => 0,
      turn: 0,
      resting: () => false,
    });
    expect(ids(team.order)).toEqual(['e', 'd']);
    expect(team.anyAccount).toBe(true);
  });

  it('never a paused or broken account', () => {
    const p = mailPickOrder({
      accounts: [account('x', { enabled: false }), account('y', { smtp: null })],
      group: 'codes',
      strategy: 'failover',
      sentToday: () => 0,
      turn: 0,
      resting: () => false,
    });
    expect(p.order).toEqual([]);
    expect(p.anyAccount).toBe(false);
  });

  it('kinds map to groups, unknown ones by lane', () => {
    expect(mailGroupOf('verify-code', 'priority')).toBe('codes');
    expect(mailGroupOf('trade-summary', 'bulk')).toBe('updates');
    expect(mailGroupOf('staff-invite', 'bulk')).toBe('team');
    expect(mailGroupOf('privacy-answer', 'bulk')).toBe('account');
    expect(mailGroupOf('something-new', 'priority')).toBe('codes');
    expect(mailGroupOf(undefined, 'bulk')).toBe('updates');
  });
});

describe('mail accounts: reading an SMTP failure', () => {
  it('tells the address, the account, the rate and the connection apart', () => {
    expect(readSmtpFailure({ responseCode: 550, response: '550 5.1.1 User unknown' }).kind).toBe(
      'recipient',
    );
    expect(readSmtpFailure({ code: 'EAUTH', responseCode: 535 }).kind).toBe('account');
    expect(readSmtpFailure({ responseCode: 421, response: '421 Try again later' }).kind).toBe(
      'throttled',
    );
    expect(
      readSmtpFailure({ responseCode: 550, response: '550 5.4.6 Daily sending quota exceeded' }),
    ).toEqual({ kind: 'throttled', restMs: 60 * 60_000 });
    expect(readSmtpFailure({ code: 'ETIMEDOUT', message: 'Connection timeout' }).kind).toBe(
      'connection',
    );
    expect(
      readSmtpFailure({ code: 'EENVELOPE', response: '553 5.7.1 Sender address rejected' }).kind,
    ).toBe('account');
    expect(readSmtpFailure({ code: 'EENVELOPE', response: '550 No such user' }).kind).toBe(
      'recipient',
    );
    expect(
      readSmtpFailure({ responseCode: 553, response: '553 5.1.8 Sender domain not found' }).kind,
    ).toBe('account');
    expect(
      readSmtpFailure({ responseCode: 550, response: '550 5.1.1 Recipient address rejected' })
        .kind,
    ).toBe('recipient');
    expect(readSmtpFailure(new Error('odd')).kind).toBe('other');
  });

  it('only an answer about the email itself is final', () => {
    expect(isPermanentSmtpError({ responseCode: 550, response: '550 5.1.1 User unknown' })).toBe(
      true,
    );
    expect(isPermanentSmtpError({ code: 'EAUTH', responseCode: 535 })).toBe(false);
    expect(
      isPermanentSmtpError({ responseCode: 550, response: '550 Daily sending quota exceeded' }),
    ).toBe(false);
    expect(isPermanentSmtpError({ responseCode: 421 })).toBe(false);
  });
});

describe('mail accounts: the console form', () => {
  const base = {
    label: 'Zoho',
    enabled: 'on',
    groups: ['codes', 'updates'],
    host: 'smtp.zoho.in',
    security: 'starttls',
    port: '',
    user: 'no-reply@stockvirtue.com',
    pass: ' p w ',
    from: 'StockVirtue <no-reply@stockvirtue.com>',
    perMinute: '',
    perHour: '1,000',
    perDay: '0',
  };

  it('reads a new account', () => {
    const { input, problems } = mailAccountFromForm(base, {
      source: 'admin',
      creating: true,
    });
    expect(problems).toEqual([]);
    expect(input).toEqual({
      label: 'Zoho',
      enabled: true,
      limits: { perMinute: null, perHour: 1000, perDay: null },
      groups: ['codes', 'updates'],
      smtp: {
        host: 'smtp.zoho.in',
        port: 587,
        secure: false,
        user: 'no-reply@stockvirtue.com',
        pass: ' p w ',
        from: 'StockVirtue <no-reply@stockvirtue.com>',
      },
    });
    const tls = mailAccountFromForm({ ...base, security: 'tls' }, {
      source: 'admin',
      creating: true,
    });
    expect(tls.input.smtp).toMatchObject({ secure: true, port: 465 });
  });

  it('refuses what would not work', () => {
    const { problems } = mailAccountFromForm(
      {
        ...base,
        label: '',
        groups: [],
        host: 'https://smtp.zoho.in:587',
        port: '99999',
        user: '',
        pass: '',
        from: 'not an address',
        perMinute: '-3',
      },
      { source: 'admin', creating: true },
    );
    expect(problems.map((p) => p.field).sort()).toEqual(
      ['from', 'groups', 'host', 'label', 'pass', 'perMinute', 'port', 'user'].sort(),
    );
  });

  it('a blank password keeps the saved one when editing', () => {
    const { input, problems } = mailAccountFromForm(
      { ...base, pass: '' },
      { source: 'admin', creating: false },
    );
    expect(problems).toEqual([]);
    expect(input.smtp?.pass).toBe('');
  });

  it('a .env account form changes only its name, kinds, limits and whether it is active', () => {
    const { input, problems } = mailAccountFromForm(
      { label: 'Main', groups: 'codes', perDay: '500' },
      { source: 'env' },
    );
    expect(problems).toEqual([]);
    expect(input).toEqual({
      label: 'Main',
      enabled: false,
      limits: { perMinute: null, perHour: null, perDay: 500 },
      groups: ['codes'],
    });
  });
});

describe('MailTransport: several accounts', () => {
  const logger = new Logger('test');
  const message = { to: 'user@x.test', subject: 'S', text: 'T' };

  function setup(accounts: MailAccount[], strategy = 'failover') {
    const state = new MailAccountState(null, logger);
    const fake = {
      current: async () => ({ accounts, strategy, version: 1 }),
      peek: () => accounts,
      state,
    };
    const transport = new MailTransport(
      { get: () => ({ priorityPool: 1, bulkPool: 1 }) } as never,
      fake as never,
    );
    const sent: string[] = [];
    const behave = new Map<string, (() => Promise<unknown>)[]>();
    (transport as unknown as { pool: unknown }).pool = (a: MailAccount) => ({
      sendMail: async () => {
        const next = behave.get(a.id)?.shift();
        if (next) await next();
        sent.push(a.id);
      },
    });
    const fail = (id: string, err: object) => {
      const list = behave.get(id) ?? [];
      list.push(() => Promise.reject(Object.assign(new Error('smtp'), err)));
      behave.set(id, list);
    };
    return { transport, sent, fail, state };
  }

  it('moves on when an account is slowed down, and rests it', async () => {
    const { transport, sent, fail, state } = setup([account('a'), account('b')]);
    fail('a', { responseCode: 421, response: '421 4.7.0 Try again later' });
    await sendingKind('verify-code', () => transport.deliver('priority', message));
    expect(sent).toEqual(['b']);
    expect((await state.look(['a'])).resting.has('a')).toBe(true);
    await sendingKind('verify-code', () => transport.deliver('priority', message));
    expect(sent).toEqual(['b', 'b']);
  });

  it('stops at an answer about the address: any account would get the same', async () => {
    const { transport, sent, fail } = setup([account('a'), account('b')]);
    fail('a', { responseCode: 550, response: '550 5.1.1 User unknown' });
    await expect(transport.deliver('bulk', message)).rejects.toMatchObject({
      responseCode: 550,
    });
    expect(sent).toEqual([]);
  });

  it('passes over an account at its limit', async () => {
    const { transport, sent } = setup([
      account('a', { limits: { perMinute: 1, perHour: null, perDay: null } }),
      account('b'),
    ]);
    await transport.deliver('bulk', message);
    await transport.deliver('bulk', message);
    expect(sent).toEqual(['a', 'b']);
  });

  it('sends each kind from the accounts set to send it', async () => {
    const { transport, sent } = setup([
      account('a', { groups: ['updates'] }),
      account('b', { groups: ['codes'] }),
    ]);
    await sendingKind('verify-code', () => transport.deliver('priority', message));
    await sendingKind('trade-summary', () => transport.deliver('bulk', message));
    expect(sent).toEqual(['b', 'a']);
  });

  it('takes turns, or picks the least used today', async () => {
    const rr = setup([account('a'), account('b')], 'round-robin');
    for (let i = 0; i < 4; i++) await rr.transport.deliver('bulk', message);
    expect(new Set([rr.sent[0], rr.sent[1]]).size).toBe(2);
    expect(rr.sent[2]).toBe(rr.sent[0]);
    const lu = setup([account('a'), account('b')], 'least-used');
    for (let i = 0; i < 3; i++) await lu.transport.deliver('bulk', message);
    expect(lu.sent).toEqual(['a', 'b', 'a']);
  });

  it('with every account paused, nothing is sent and it says why', async () => {
    const { transport } = setup([account('a', { enabled: false })]);
    await expect(transport.deliver('bulk', message)).rejects.toBeInstanceOf(NoMailAccountFree);
  });

  it('a resting account is still the last resort', async () => {
    const { transport, sent, fail } = setup([account('a')]);
    fail('a', { responseCode: 421, response: '421 Try again later' });
    await expect(transport.deliver('priority', message)).rejects.toMatchObject({
      responseCode: 421,
    });
    await transport.deliver('priority', message);
    expect(sent).toEqual(['a']);
  });
});

describe('MailAccountsService: changes from the console', () => {
  const box = new SecretBox('k'.repeat(40));
  function setup(envSmtp = { host: 'smtp.env.test', user: 'u', pass: 'p' }) {
    let row: { value: unknown; version: number } | null = null;
    const prisma = {
      siteConfig: {
        findUnique: async () => row,
        create: async ({ data }: { data: { value: unknown; version: number } }) => {
          row = { value: data.value, version: data.version };
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: { version: number };
          data: { value: unknown };
        }) => {
          if (!row || row.version !== where.version) return { count: 0 };
          row = { value: data.value, version: row.version + 1 };
          return { count: 1 };
        },
      },
    };
    const config = {
      get: () => ({ ...envSmtp, port: 587, secure: false, from: FROM }),
    };
    const svc = new MailAccountsService(prisma as never, config as never, box as never);
    return { svc, row: () => row };
  }
  const form = {
    label: 'Zoho',
    enabled: true,
    limits: NO_LIMITS,
    groups: ['codes' as const],
    smtp: { host: 'smtp.zoho.in', port: 587, secure: false, user: 'z', pass: 'zp', from: '' },
  };

  it('adds an account with its password sealed, never stored as typed', async () => {
    const { svc, row } = setup();
    const id = await svc.create(form, 0);
    expect(JSON.stringify(row()?.value)).not.toContain('"zp"');
    const view = await svc.view();
    expect(view.version).toBe(1);
    expect(view.rows.map((r) => r.account.id)).toEqual(['env-0', id]);
    expect(view.rows[1].account.smtp?.pass).toBe('zp');
  });

  it('refuses a stale version, and leaving no account able to send', async () => {
    const { svc } = setup();
    await svc.create(form, 0);
    await expect(svc.setStrategy('least-used', 0)).rejects.toBeInstanceOf(StaleMailAccounts);
    const { svc: single } = setup();
    await expect(single.setEnabled('env-0', false, 0)).rejects.toBeInstanceOf(
      MailAccountRefused,
    );
  });

  it('a .env account can be paused but not deleted while it is in the .env', async () => {
    const { svc } = setup();
    await svc.create(form, 0);
    await svc.setEnabled('env-0', false, 1);
    expect(svc.removable('env-0')).toBe(false);
    await expect(svc.remove('env-0', 2)).rejects.toBeInstanceOf(MailAccountRefused);
    const after = await svc.view();
    expect(after.rows[0].account.enabled).toBe(false);
  });

  it('editing keeps the saved password when none is typed', async () => {
    const { svc } = setup();
    const id = await svc.create(form, 0);
    await svc.update(id, { ...form, label: 'Zoho 2', smtp: { ...form.smtp, pass: '' } }, 1);
    const found = await svc.account(id);
    expect(found?.account).toMatchObject({ label: 'Zoho 2' });
    expect(found?.account.smtp?.pass).toBe('zp');
  });

  it('with no SMTP in the .env, an account added here is used at once', async () => {
    const { svc } = setup({ host: '', user: '', pass: '' });
    expect(svc.peek()).toEqual([]);
    const id = await svc.create(form, 0);
    expect(svc.peek().map((a) => a.id)).toEqual([id]);
    expect(svc.peek()[0].smtp?.pass).toBe('zp');
    // A failed save keeps the list in use (and reads it again next time).
    await expect(svc.setStrategy('least-used', 0)).rejects.toBeInstanceOf(StaleMailAccounts);
    expect(svc.peek().map((a) => a.id)).toEqual([id]);
  });

  it('moves accounts up and down', async () => {
    const { svc } = setup();
    const id = await svc.create(form, 0);
    await svc.move(id, 'up', 1);
    const view = await svc.view();
    expect(view.rows.map((r) => r.account.id)).toEqual([id, 'env-0']);
  });
});
