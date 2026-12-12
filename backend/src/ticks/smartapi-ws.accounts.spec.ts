import { WebSocket } from 'ws';
import { LivePricesService } from '../smartapi/live-prices.service';
import { SmartApiWsService } from './smartapi-ws.service';

/**
 * The live feed with several SmartAPI accounts. connect() is replaced in
 * every test, so no socket to Angel One is ever opened.
 */
describe('SmartApiWsService: the live feed across accounts', () => {
  const made: SmartApiWsService[] = [];
  function feed(preferred: { accountId: string; apiKey: string; clientCode: string }) {
    let listener: (() => void) | null = null;
    const smartapi = {
      canStream: () => true,
      onAccountsChanged: (l: () => void) => {
        listener = l;
        return () => (listener = null);
      },
      preferredFeed: jest.fn((avoid?: ReadonlySet<string>) =>
        avoid?.has(preferred.accountId)
          ? { accountId: 'b', apiKey: 'kb', clientCode: 'B' }
          : preferred,
      ),
      noteFeedAccount: jest.fn(),
    };
    const svc = new SmartApiWsService(
      { get: () => ({ pin: '1234', apiKey: 'k', clientCode: 'c' }) } as never,
      smartapi as never,
      { publish: jest.fn(async () => {}) } as never,
      new LivePricesService(),
    );
    made.push(svc);
    const s = svc as any;
    s.connect = jest.fn(async () => {});
    const open = (accountId: string, openedAt = Date.now()) => {
      s.ws = { readyState: WebSocket.OPEN, send: jest.fn(), close: jest.fn() };
      s.feedOn = { accountId, apiKey: `k-${accountId}`, clientCode: accountId, openedAt: 0 };
      s.onOpen();
      s.feedOn.openedAt = openedAt;
      return s.ws as { close: jest.Mock };
    };
    const drop = () => s.onClose(1006, 'gone');
    return { svc, s, smartapi, open, drop, changed: () => listener?.() };
  }

  // Stops each feed's heartbeat and reconnect timers.
  afterEach(async () => {
    for (const svc of made.splice(0)) await svc.onModuleDestroy();
    jest.useRealTimers();
  });

  it('moves to the account that should now carry it', async () => {
    jest.useFakeTimers();
    const f = feed({ accountId: 'b', apiKey: 'kb', clientCode: 'B' });
    await f.svc.onModuleInit();
    f.s.connect.mockClear();
    const ws = f.open('a');
    expect(f.smartapi.noteFeedAccount).toHaveBeenCalledWith('a');
    f.changed();
    expect(ws.close).toHaveBeenCalled();
    f.drop();
    // A move is not a drop: no strike, and the reconnect comes at once.
    expect(f.s.strikes.size).toBe(0);
    expect(f.smartapi.noteFeedAccount).toHaveBeenLastCalledWith(null);
    jest.advanceTimersByTime(1_000);
    expect(f.s.connect).toHaveBeenCalledTimes(1);
  });

  it('stays put when the same account (and keys) should carry it', async () => {
    const f = feed({ accountId: 'a', apiKey: 'k-a', clientCode: 'a' });
    await f.svc.onModuleInit();
    const ws = f.open('a');
    f.changed();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('moves when the account’s keys change', async () => {
    const f = feed({ accountId: 'a', apiKey: 'new-key', clientCode: 'a' });
    await f.svc.onModuleInit();
    const ws = f.open('a');
    f.changed();
    expect(ws.close).toHaveBeenCalled();
  });

  it('three quick drops in a row keep the feed off that account for a while', async () => {
    jest.useFakeTimers();
    const f = feed({ accountId: 'a', apiKey: 'k-a', clientCode: 'a' });
    await f.svc.onModuleInit();
    for (let i = 0; i < 3; i++) {
      f.open('a');
      f.drop();
      jest.runOnlyPendingTimers();
    }
    const avoid: Set<string> = f.s.avoided();
    expect([...avoid]).toEqual(['a']);
    // The next connection asks for another account, and the reconnect
    // comes at once.
    expect(f.s.reconnectDelay).toBe(2_000);
    // Ten minutes on, the account is back in the running.
    jest.advanceTimersByTime(10 * 60_000 + 1);
    expect(f.s.avoided().size).toBe(0);
  });

  it('a connection that held clears its account’s count', async () => {
    const f = feed({ accountId: 'a', apiKey: 'k-a', clientCode: 'a' });
    await f.svc.onModuleInit();
    f.open('a');
    f.drop();
    expect(f.s.strikes.get('a')).toBe(1);
    clearTimeout(f.s.reconnectTimer);
    f.s.reconnectTimer = null;
    f.open('a', Date.now() - 120_000);
    f.drop();
    expect(f.s.strikes.has('a')).toBe(false);
    clearTimeout(f.s.reconnectTimer);
  });

  it('starts once an account can sign in, if it could not at start', async () => {
    const f = feed({ accountId: 'a', apiKey: 'k-a', clientCode: 'a' });
    f.smartapi.canStream = () => false;
    await f.svc.onModuleInit();
    expect(f.s.connect).not.toHaveBeenCalled();
    f.smartapi.canStream = () => true;
    f.changed();
    expect(f.s.connect).toHaveBeenCalledTimes(1);
  });
});
