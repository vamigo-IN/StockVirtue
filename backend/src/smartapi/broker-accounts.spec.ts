import { AxiosError } from 'axios';
import { SecretBox } from '../common/secret-box';
import {
  UNREADABLE_BROKER,
  brokerAccountFromForm,
  brokerPickOrder,
  envDefaultBroker,
  maskClientCode,
  mergeBrokerAccounts,
  numberedBrokerAccounts,
  parseBrokerAccountsDoc,
  serviceOfBucket,
} from './broker-accounts';
import { BrokerRefused } from './smartapi.breaker';
import { SmartApiRateLimiter } from './smartapi.rate-limiter';
import { SmartApiService } from './smartapi.service';

// Every account added in a test gets a fake client: nothing here reaches
// Angel One. (jest.mock is hoisted above the imports.)
const mockClients = new Map<string, { post: jest.Mock; get: jest.Mock }>();
jest.mock('./smartapi.client', () => {
  const actual = jest.requireActual('./smartapi.client');
  return {
    ...actual,
    smartApiHttp: (apiKey: string) => {
      const http = { post: jest.fn(), get: jest.fn() };
      mockClients.set(apiKey, http);
      return http;
    },
  };
});

const SECRET = 'JBSWY3DPEHPK3PXP';

describe('SmartAPI accounts: the rules', () => {
  it('each kind of call belongs to a service; the login to every account', () => {
    expect(serviceOfBucket('ltp')).toBe('quotes');
    expect(serviceOfBucket('quote')).toBe('quotes');
    expect(serviceOfBucket('candles')).toBe('candles');
    expect(serviceOfBucket('marketData')).toBe('marketData');
    expect(serviceOfBucket('margin')).toBe('margin');
    expect(serviceOfBucket('login')).toBeNull();
  });

  it('orders the accounts: those that can start now, then by wait, then held ones', () => {
    const c = (account: string, index: number, waitMs: number | null, hourLeft: number | null = null) => ({
      account,
      index,
      waitMs,
      hourLeft,
    });
    const list = [c('a', 0, null), c('b', 1, 5_000), c('c', 2, 0), c('d', 3, 100), c('e', 4, 900)];
    expect(brokerPickOrder(list, 'failover', 0)).toEqual(['c', 'd', 'e', 'b', 'a']);
    expect(brokerPickOrder(list, 'round-robin', 1)).toEqual(['d', 'c', 'e', 'b', 'a']);
    const room = [c('a', 0, 0, 10), c('b', 1, 0, 400), c('c', 2, 0, null)];
    expect(brokerPickOrder(room, 'least-used', 0)).toEqual(['c', 'b', 'a']);
  });

  it('reads the .env sets', () => {
    expect(envDefaultBroker({})).toBeNull();
    expect(envDefaultBroker({ apiKey: 'k', clientCode: 'C1' })?.missing).toEqual([
      'SMARTAPI_PIN',
      'SMARTAPI_TOTP_SECRET',
    ]);
    const sets = numberedBrokerAccounts({
      SMARTAPI_KEY1: 'k1',
      SMARTAPI_CLIENT_CODE1: 'C1',
      SMARTAPI_PIN1: '1234',
      SMARTAPI_TOTP_SECRET1: SECRET,
      SMARTAPI_KEY2: 'k2',
      SMARTAPI_LIMITS: 'not a set',
    });
    expect(sets.map((s) => s.slot)).toEqual([1, 2]);
    expect(sets[0].creds).toEqual({
      apiKey: 'k1',
      clientCode: 'C1',
      pin: '1234',
      totpSecret: SECRET,
    });
    expect(sets[1].creds).toBeNull();
    expect(sets[1].missing).toEqual([
      'SMARTAPI_CLIENT_CODE2',
      'SMARTAPI_PIN2',
      'SMARTAPI_TOTP_SECRET2',
    ]);
  });

  it('merges the saved list with the .env, opening the saved keys', () => {
    const box = new SecretBox('k'.repeat(40));
    const seal = (s: string) => box.seal(s, 'broker-account');
    const doc = parseBrokerAccountsDoc({
      strategy: 'round-robin',
      accounts: [
        {
          id: '0d7e3f0e-0000-4000-8000-000000000001',
          label: 'Second',
          services: ['candles', 'feed', 'bogus'],
          creds: {
            clientCode: 'B22',
            apiKeySealed: seal('kb'),
            pinSealed: seal('4321'),
            totpSealed: seal(SECRET),
          },
        },
        { id: 'env-0', label: 'Main', enabled: false, creds: { clientCode: 'X' } },
        {
          id: '0d7e3f0e-0000-4000-8000-000000000002',
          label: 'Broken',
          creds: { clientCode: 'C3', apiKeySealed: 'x', pinSealed: 'y', totpSealed: 'z' },
        },
        { id: '0d7e3f0e-0000-4000-8000-000000000003', label: 'No keys' },
      ],
    });
    expect(doc.strategy).toBe('round-robin');
    expect(doc.accounts.find((a) => a.id === 'env-0')?.creds).toBeUndefined();
    const env = [envDefaultBroker({ apiKey: 'ka', clientCode: 'A1', pin: '1111', totpSecret: SECRET })!];
    const list = mergeBrokerAccounts(doc, env, (s) => box.open(s, 'broker-account'));
    expect(list.map((a) => a.label)).toEqual(['Second', 'Main', 'Broken']);
    expect(list[0]).toMatchObject({
      source: 'admin',
      services: ['candles', 'feed'],
      creds: { apiKey: 'kb', clientCode: 'B22', pin: '4321', totpSecret: SECRET },
    });
    expect(list[1]).toMatchObject({ source: 'env', enabled: false, creds: { apiKey: 'ka' } });
    expect(list[2]).toMatchObject({ creds: null, problem: UNREADABLE_BROKER });
  });

  it('reads the console form', () => {
    const ok = brokerAccountFromForm(
      {
        label: 'Second',
        enabled: 'on',
        services: ['quotes', 'feed'],
        clientCode: 'b22',
        apiKey: 'abcDEF12',
        pin: '4321',
        totpSecret: 'jbsw y3dp-ehpk 3pxp',
      },
      { source: 'admin', creating: true },
    );
    expect(ok.problems).toEqual([]);
    expect(ok.input).toEqual({
      label: 'Second',
      enabled: true,
      services: ['quotes', 'feed'],
      creds: { clientCode: 'B22', apiKey: 'abcDEF12', pin: '4321', totpSecret: SECRET },
    });
    const bad = brokerAccountFromForm(
      { label: '', services: [], clientCode: 'b 2', apiKey: '', pin: '12', totpSecret: '123456' },
      { source: 'admin', creating: true },
    );
    expect(bad.problems.map((p) => p.field).sort()).toEqual(
      ['apiKey', 'clientCode', 'label', 'pin', 'services', 'totpSecret'].sort(),
    );
    const keep = brokerAccountFromForm(
      { label: 'Second', services: 'quotes', clientCode: 'B22' },
      { source: 'admin', creating: false },
    );
    expect(keep.problems).toEqual([]);
    expect(maskClientCode('A123456')).toBe('A1•••56');
    expect(maskClientCode(null)).toBe('—');
  });
});

describe('SmartApiService: several accounts', () => {
  const PRIMARY = { apiKey: 'ka', clientCode: 'A1', pin: '1111', totpSecret: SECRET };
  const ok = (data: unknown) => ({ data: { status: true, data } });
  const refused = () =>
    new AxiosError('rate', 'ERR_BAD_RESPONSE', undefined, undefined, {
      status: 429,
      data: { message: 'Access denied because of exceeding access rate' },
    } as never);

  function setup(
    accounts: Array<{
      id: string;
      services?: string[];
      enabled?: boolean;
      creds?: typeof PRIMARY | null;
    }>,
    strategy = 'failover',
    primary = PRIMARY,
  ) {
    const sessions = new Map<string, string>();
    const session = (jwt: string) =>
      JSON.stringify({ jwtToken: jwt, refreshToken: 'r', feedToken: `feed-${jwt}` });
    sessions.set('smartapi:session', session('jwt-env-0'));
    for (const a of accounts) {
      if (a.id !== 'env-0') sessions.set(`smartapi:session:${a.id}`, session(`jwt-${a.id}`));
    }
    const redis = {
      client: {
        get: jest.fn(async (k: string) => sessions.get(k) ?? null),
        set: jest.fn(async () => 'OK'),
        del: jest.fn(async (k: string) => sessions.delete(k)),
        ttl: jest.fn(async () => 3600),
      },
    };
    const primaryHttp = { post: jest.fn(), get: jest.fn() };
    const snapshot = {
      strategy,
      version: 1,
      accounts: accounts.map((a) => ({
        id: a.id,
        label: a.id.toUpperCase(),
        source: a.id.startsWith('env-') ? 'env' : 'admin',
        slot: a.id.startsWith('env-') ? Number(a.id.slice(4)) : null,
        enabled: a.enabled ?? true,
        services: a.services ?? ['quotes', 'candles', 'marketData', 'margin', 'feed', 'website'],
        clientCode: a.creds?.clientCode ?? null,
        creds:
          a.creds === undefined
            ? { apiKey: `key-${a.id}`, clientCode: `C${a.id}`, pin: '2222', totpSecret: SECRET }
            : a.creds,
        problem: null,
      })),
    };
    const listeners = new Set<() => void>();
    const registry = {
      current: jest.fn(async () => snapshot),
      onChange: (l: () => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    };
    const svc = new SmartApiService(
      { get: () => primary } as never,
      redis as never,
      { http: primaryHttp } as never,
      new SmartApiRateLimiter(),
      registry as never,
    );
    const http = (id: string) =>
      id === 'env-0' ? primaryHttp : mockClients.get(`key-${id}`)!;
    return { svc, http, redis, snapshot, listeners };
  }

  const ltp = { exchange: 'NSE', tradingsymbol: 'X', symboltoken: '1' };

  afterEach(() => mockClients.clear());

  it('moves a call to the next account when Angel One refuses the first, and holds the first back', async () => {
    const { svc, http } = setup([{ id: 'env-0', creds: PRIMARY }, { id: 'b' }]);
    await svc.onModuleInit();
    try {
      http('env-0').post.mockResolvedValueOnce(ok({ ltp: 1 })).mockRejectedValueOnce(refused());
      http('b').post.mockResolvedValue(ok({ ltp: 2 }));
      expect(await svc.getLtp(ltp)).toEqual({ ltp: 1 });
      expect(await svc.getLtp(ltp)).toEqual({ ltp: 2 });
      // Held back now: the next call goes straight to the other account.
      expect(await svc.getLtp(ltp)).toEqual({ ltp: 2 });
      expect(http('env-0').post).toHaveBeenCalledTimes(2);
      expect(http('b').post).toHaveBeenCalledTimes(2);
      const auth = http('b').post.mock.calls[0][2].headers.Authorization;
      expect(auth).toBe('Bearer jwt-b');
    } finally {
      await svc.onModuleDestroy();
    }
  });

  it('when every account refuses, the call fails with the first refusal', async () => {
    const { svc, http } = setup([{ id: 'env-0', creds: PRIMARY }, { id: 'b' }]);
    await svc.onModuleInit();
    try {
      http('env-0').post.mockRejectedValue(refused());
      http('b').post.mockRejectedValue(refused());
      await expect(svc.getLtp(ltp)).rejects.toBeInstanceOf(BrokerRefused);
    } finally {
      await svc.onModuleDestroy();
    }
  });

  it('a call goes only to the accounts set to serve its kind', async () => {
    const { svc, http } = setup([
      { id: 'env-0', creds: PRIMARY, services: ['quotes'] },
      { id: 'b', services: ['candles'] },
    ]);
    await svc.onModuleInit();
    try {
      http('b').post.mockResolvedValue(ok([['2026-12-09T09:15:00+05:30', 1, 2, 0.5, 1.5, 10]]));
      const rows = await svc.getCandles({
        exchange: 'NSE',
        symboltoken: '1',
        interval: 'ONE_MINUTE',
        fromdate: '2026-12-09 09:15',
        todate: '2026-12-09 10:15',
      });
      expect(rows).toHaveLength(1);
      expect(http('env-0').post).not.toHaveBeenCalled();
    } finally {
      await svc.onModuleDestroy();
    }
  });

  it('takes turns when set to', async () => {
    const { svc, http } = setup([{ id: 'env-0', creds: PRIMARY }, { id: 'b' }], 'round-robin');
    await svc.onModuleInit();
    try {
      http('env-0').post.mockResolvedValue(ok({ ltp: 'a' }));
      http('b').post.mockResolvedValue(ok({ ltp: 'b' }));
      const got = [];
      for (let i = 0; i < 4; i++) got.push((await svc.getLtp(ltp)).ltp);
      expect(got).toEqual(['a', 'b', 'a', 'b']);
    } finally {
      await svc.onModuleDestroy();
    }
  });

  it('a paused account gets nothing; the .env account without a PIN hands its calls on', async () => {
    const paused = setup([{ id: 'env-0', creds: PRIMARY, enabled: false }, { id: 'b' }]);
    await paused.svc.onModuleInit();
    try {
      paused.http('b').post.mockResolvedValue(ok({ ltp: 2 }));
      await paused.svc.getLtp(ltp);
      expect(paused.http('env-0').post).not.toHaveBeenCalled();
    } finally {
      await paused.svc.onModuleDestroy();
    }
    const noPin = setup([{ id: 'env-0', creds: null }, { id: 'b' }], 'failover', {
      ...PRIMARY,
      pin: '',
    });
    noPin.redis.client.get.mockImplementation(async (k: string) =>
      k === 'smartapi:session:b'
        ? JSON.stringify({ jwtToken: 'jwt-b', refreshToken: 'r', feedToken: 'f' })
        : null,
    );
    await noPin.svc.onModuleInit();
    try {
      noPin.http('b').post.mockResolvedValue(ok({ ltp: 2 }));
      expect(await noPin.svc.getLtp(ltp)).toEqual({ ltp: 2 });
      expect(noPin.svc.canStream()).toBe(true);
    } finally {
      await noPin.svc.onModuleDestroy();
    }
  });

  it('the live feed skips an account it kept dropping on', async () => {
    const { svc } = setup([
      { id: 'env-0', creds: PRIMARY },
      { id: 'b' },
      { id: 'c', services: ['quotes'] },
    ]);
    await svc.onModuleInit();
    try {
      expect((await svc.feedSession()).accountId).toBe('env-0');
      const next = await svc.feedSession(new Set(['env-0']));
      expect(next).toMatchObject({ accountId: 'b', apiKey: 'key-b', feedToken: 'feed-jwt-b' });
      expect(svc.preferredFeed(new Set(['env-0']))?.accountId).toBe('b');
      // Only one account stays: it carries the feed even when avoided.
      expect((await svc.feedSession(new Set(['env-0', 'b']))).accountId).toBe('env-0');
    } finally {
      await svc.onModuleDestroy();
    }
  });

  it('new keys for an account mean a new client and session', async () => {
    const { svc, snapshot, listeners, redis } = setup([{ id: 'env-0', creds: PRIMARY }, { id: 'b' }]);
    await svc.onModuleInit();
    try {
      const before = mockClients.get('key-b');
      snapshot.accounts[1].creds = { ...snapshot.accounts[1].creds!, apiKey: 'key-b2' };
      for (const l of listeners) l();
      await new Promise((r) => setImmediate(r));
      expect(mockClients.get('key-b2')).toBeDefined();
      expect(mockClients.get('key-b2')).not.toBe(before);
      expect(redis.client.del).toHaveBeenCalledWith('smartapi:session:b');
      expect(svc.preferredFeed(new Set(['env-0']))?.apiKey).toBe('key-b2');
    } finally {
      await svc.onModuleDestroy();
    }
  });

  it('“Check” asks Angel One for the Nifty 50 through one account', async () => {
    const { svc, http } = setup([{ id: 'env-0', creds: PRIMARY }, { id: 'b' }]);
    await svc.onModuleInit();
    try {
      http('b').post.mockResolvedValue(ok({ ltp: 24123.5 }));
      await expect(svc.checkAccount('b')).resolves.toContain('Nifty 50 at 24,123.5');
      expect(http('b').post.mock.calls[0][1]).toMatchObject({ symboltoken: '99926000' });
      await expect(svc.checkAccount('b')).rejects.toThrow('checked a moment ago');
      await expect(svc.checkAccount('nope')).rejects.toThrow('isn’t in use');
      const status = await svc.accountsStatus();
      expect(status.map((s) => s.id)).toEqual(['env-0', 'b']);
      expect(status[1].lastOkAt).not.toBeNull();
    } finally {
      await svc.onModuleDestroy();
    }
  });
});
