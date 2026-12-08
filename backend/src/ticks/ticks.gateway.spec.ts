import { Logger } from '@nestjs/common';
import { TicksGateway } from './ticks.gateway';

// W7 decision 2, addendum §5.11.5, §10.1 (ticks.gateway.spec.ts).
Logger.overrideLogger(false);

type U = { id: string; status: string; noticeVersion: string | null; adultConfirmedAt: Date | null };

function setup(gateOn: boolean, users: U[]) {
  const current = '2027-03';
  const listeners: (() => void)[] = [];
  const gate = {
    on: () => gateOn,
    blocks: (u: { noticeVersion: string | null; adultConfirmedAt: Date | null }) =>
      gateOn && (u.noticeVersion !== current || !u.adultConfirmedAt),
    onChange: (fn: () => void) => (listeners.push(fn), () => undefined),
  };
  const findMany = jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => users.filter((u) => where.id.in.includes(u.id)));
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => users.find((u) => u.id === where.id) ?? null,
      findMany,
    },
  };
  const jwt = { verifyAsync: async (token: string) => ({ sub: token, type: 'access' }) };
  const realtime = { onMessage: () => undefined };
  const bus = { onTick: () => undefined };
  const config = { get: () => ({ accessSecret: 'a' }) };
  const gw = new TicksGateway({} as never, bus as never, realtime as never, {} as never, jwt as never, prisma as never, config as never, gate as never);
  const sockets = new Map<string, ReturnType<typeof socket>>();
  (gw as unknown as { server: unknown }).server = { sockets: { sockets }, emit: () => undefined, to: () => ({ emit: () => undefined }) };
  gw.onModuleInit();
  return { gw, sockets, listeners, findMany, setOn: (v: boolean) => (gateOn = v) };
}

function socket(id: string, token: string) {
  return {
    id,
    data: {} as { userId?: string },
    handshake: { auth: { token }, headers: {}, query: {} },
    join: jest.fn(async () => undefined),
    disconnect: jest.fn(),
    emit: jest.fn(),
  };
}

const outdated: U = { id: 'old', status: 'ACTIVE', noticeVersion: '2026-11', adultConfirmedAt: new Date() };
const accepted: U = { id: 'new', status: 'ACTIVE', noticeVersion: '2027-03', adultConfirmedAt: new Date() };

describe('TicksGateway and the app notice gate (§5.11.5)', () => {
  it('a blocked account is disconnected inside handleConnection (no connect_error)', async () => {
    const { gw } = setup(true, [outdated, accepted]);
    const s = socket('s1', 'old');
    await gw.handleConnection(s as never);
    expect(s.disconnect).toHaveBeenCalledWith(true);
    expect(s.join).not.toHaveBeenCalled();
    expect(s.emit).not.toHaveBeenCalledWith('connect_error', expect.anything());
    const ok = socket('s2', 'new');
    await gw.handleConnection(ok as never);
    expect(ok.disconnect).not.toHaveBeenCalled();
    expect(ok.join).toHaveBeenCalledWith('user:new');
  });

  it('with the switch off it connects', async () => {
    const { gw } = setup(false, [outdated]);
    const s = socket('s1', 'old');
    await gw.handleConnection(s as never);
    expect(s.disconnect).not.toHaveBeenCalled();
    expect(s.join).toHaveBeenCalledWith('user:old');
  });

  it('a notice-state change disconnects only the blocked local sockets, after one query for their accounts', async () => {
    const { gw, sockets, listeners, findMany, setOn } = setup(false, [outdated, accepted]);
    for (const [id, token] of [['a', 'old'], ['b', 'new'], ['c', 'old']] as const) {
      const s = socket(id, token);
      await gw.handleConnection(s as never);
      sockets.set(id, s);
    }
    expect([...sockets.values()].every((s) => !s.disconnect.mock.calls.length)).toBe(true);
    setOn(true);
    expect(listeners).toHaveLength(1);
    await gw.dropBlockedSockets();
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where.id.in.sort()).toEqual(['new', 'old']);
    expect(sockets.get('a')!.disconnect).toHaveBeenCalledWith(true);
    expect(sockets.get('c')!.disconnect).toHaveBeenCalledWith(true);
    expect(sockets.get('b')!.disconnect).not.toHaveBeenCalled();
  });

  it('switching off drops nothing', async () => {
    const { gw, sockets, findMany } = setup(false, [outdated]);
    const s = socket('a', 'old');
    await gw.handleConnection(s as never);
    sockets.set('a', s);
    await expect(gw.dropBlockedSockets()).resolves.toBe(0);
    expect(findMany).not.toHaveBeenCalled();
    expect(s.disconnect).not.toHaveBeenCalled();
  });
});
