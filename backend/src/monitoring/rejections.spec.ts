import { EventEmitter } from 'node:events';
import { of } from 'rxjs';
import { MonitoringService, TrafficEvent } from './monitoring.service';
import {
  BEFORE_ROUTING,
  NO_ROUTE,
  recordRejections,
  TrafficInterceptor,
} from './traffic.interceptor';

/// Local only (never pushed). The Traffic page now counts requests turned
/// down before a handler (guards, unknown routes), without letting expired
/// tokens behind a shared carrier IP trip the auth-failure signal.

const monitoring = (enabled = true) => ({
  isEnabled: () => enabled,
  record: jest.fn(async (_e: TrafficEvent) => undefined),
});
const request = (over: Record<string, unknown> = {}) => ({
  method: 'GET',
  baseUrl: '',
  route: { path: '/api/rooms/:id' },
  headers: { 'user-agent': 'app', 'x-request-id': 'rid-1' },
  ip: '203.0.113.9',
  ...over,
});
const response = (statusCode: number) =>
  Object.assign(new EventEmitter(), { statusCode, setHeader: jest.fn() });

describe('recordRejections', () => {
  it('records a guard’s 401 with its route, as turned down before the handler', () => {
    const m = monitoring();
    const next = jest.fn();
    const res = response(401);
    recordRejections(m as never)(request() as never, res as never, next);
    expect(next).toHaveBeenCalled();
    res.emit('finish');
    expect(m.record).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        route: '/api/rooms/:id',
        status: 401,
        ip: '203.0.113.9',
        userId: null,
        requestId: 'rid-1',
        preHandler: true,
      }),
    );
  });

  it('labels requests no route matched, or answered before routing', () => {
    const m = monitoring();
    for (const [status, label] of [
      [404, NO_ROUTE],
      [413, BEFORE_ROUTING],
    ] as const) {
      const res = response(status);
      recordRejections(m as never)(request({ route: undefined }) as never, res as never, jest.fn());
      res.emit('finish');
      expect(m.record).toHaveBeenLastCalledWith(expect.objectContaining({ route: label, status }));
    }
  });

  it('leaves to the interceptor what reached a handler, and ignores non-refusals', async () => {
    const m = monitoring();
    const req = request();
    const res = response(200);
    recordRejections(m as never)(req as never, res as never, jest.fn());
    const ctx = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    };
    await new TrafficInterceptor(m as never)
      .intercept(ctx as never, { handle: () => of({ ok: true }) })
      .toPromise();
    res.statusCode = 400; // e.g. a handler's own refusal: the interceptor's
    res.emit('finish');
    expect(m.record).toHaveBeenCalledTimes(1);
    expect(m.record.mock.calls[0][0].preHandler).toBeUndefined();

    const preflight = response(204);
    recordRejections(m as never)(request({ method: 'OPTIONS' }) as never, preflight as never, jest.fn());
    preflight.emit('finish');
    expect(m.record).toHaveBeenCalledTimes(1);
  });

  it('does nothing while monitoring is off', () => {
    const m = monitoring(false);
    const res = response(401);
    const next = jest.fn();
    recordRejections(m as never)(request() as never, res as never, next);
    res.emit('finish');
    expect(next).toHaveBeenCalled();
    expect(m.record).not.toHaveBeenCalled();
    expect(res.listenerCount('finish')).toBe(0);
  });
});

describe('abuse signals', () => {
  const service = () => {
    const svc = new MonitoringService(
      {} as never,
      {} as never,
      { get: () => ({ enabled: true, sampleRate: 100, autoBlock: false }) } as never,
    );
    const bumped: string[] = [];
    jest.spyOn(svc as any, 'bump').mockImplementation(async (...args: unknown[]) => {
      bumped.push(String(args[0]).split(':').slice(0, 2).join(':'));
      return 1;
    });
    return { svc, bumped };
  };
  const evt = (status: number, preHandler?: boolean): TrafficEvent => ({
    method: 'GET',
    route: '/api/portfolio',
    status,
    latencyMs: 3,
    ip: '203.0.113.9',
    ...(preHandler ? { preHandler } : {}),
  });

  it('a handler’s 401/429 feeds the auth-failure and throttle signals; a guard’s doesn’t', async () => {
    const { svc, bumped } = service();
    const run = (e: TrafficEvent) =>
      (svc as any).evaluateAbuse(e, e.ip, Date.parse('2026-12-08T10:00:00Z'));
    await run(evt(401));
    await run(evt(429));
    expect(bumped).toEqual(['mon:rate', 'mon:authfail', 'mon:rate', 'mon:throttled']);
    bumped.length = 0;
    await run(evt(401, true));
    await run(evt(403, true));
    await run(evt(429, true));
    expect(bumped).toEqual(['mon:rate', 'mon:rate', 'mon:rate']); // the flood signal only
  });
});
