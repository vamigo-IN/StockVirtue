/**
 * SmartApiService: the marketData endpoints' "No data available" answer
 * (local spec, never staged).
 *
 *   cd backend && npx jest src/smartapi/smartapi.no-data.spec.ts
 *
 * Before the market opens Angel One answers PCR, F&O gainers / losers and OI
 * buildup with `status: false, message: "No data available"`. That used to
 * be thrown, so the app got a 500 and the log a stack trace (production,
 * 9 Dec 2026, 7:45 IST). Now it is an empty list, or the last good answer
 * when there is one from the past 5 minutes. A real error still throws.
 * The broker is a fake; every number is local test data on a faked clock.
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { SmartApiService } from './smartapi.service';

/** Wednesday 9 Dec 2026, 07:45 IST (before the open). */
const T0 = Date.parse('2026-12-09T02:15:00Z');

const NO_DATA = { status: false, message: 'No data available', errorcode: null };
const PCR_ROWS = [{ tradingSymbol: 'NIFTY26DEC', pcr: 0.92 }];

let warn: jest.SpyInstance;
let error: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
  jest.useRealTimers();
});

/** SmartApiService on a fake broker whose answers come from `answers`. */
function smartApi(answers: unknown[]) {
  const reply = jest.fn(() => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    return Promise.resolve({ data: next });
  });
  const session = { jwtToken: 'jwt', refreshToken: 'r', feedToken: 'f' };
  const redis = {
    client: {
      get: jest.fn(() => Promise.resolve(JSON.stringify(session))),
      del: jest.fn(() => Promise.resolve(1)),
    },
  };
  const config = { get: () => ({ pin: '', clientCode: 'T', totpSecret: '' }) };
  const limiter = { acquire: jest.fn(() => Promise.resolve()) };
  const service = new SmartApiService(
    config as never,
    redis as never,
    { http: { post: reply, get: reply } } as never,
    limiter as never,
  );
  return { service, reply };
}

describe('SmartApiService marketData: "No data available"', () => {
  it('answers PCR with an empty list instead of throwing', async () => {
    const { service } = smartApi([NO_DATA]);
    await expect(service.getPutCallRatio()).resolves.toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it('answers F&O gainers / losers and OI buildup with empty lists', async () => {
    const { service } = smartApi([NO_DATA]);
    await expect(
      service.getGainersLosers('PercPriceGainers', 'NEAR'),
    ).resolves.toEqual([]);
    await expect(
      service.getOIBuildup('Long Built Up', 'NEAR'),
    ).resolves.toEqual([]);
  });

  it('keeps the empty answer as briefly as any answer (10 s for PCR)', async () => {
    const { service, reply } = smartApi([NO_DATA]);
    await service.getPutCallRatio();
    await jest.advanceTimersByTimeAsync(5_000);
    await service.getPutCallRatio();
    expect(reply).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5_500);
    await service.getPutCallRatio();
    expect(reply).toHaveBeenCalledTimes(2);
  });

  it('serves the last good answer from the past 5 minutes instead', async () => {
    const { service } = smartApi([
      { status: true, message: 'SUCCESS', errorcode: '', data: PCR_ROWS },
      NO_DATA,
    ]);
    await expect(service.getPutCallRatio()).resolves.toEqual(PCR_ROWS);
    await jest.advanceTimersByTimeAsync(11_000);
    await expect(service.getPutCallRatio()).resolves.toEqual(PCR_ROWS);
    // Past 5 minutes the good answer is too old: empty.
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    await expect(service.getPutCallRatio()).resolves.toEqual([]);
  });

  it("still throws the broker's other errors", async () => {
    const { service } = smartApi([
      { status: false, message: 'Invalid Token', errorcode: 'AG8001' },
    ]);
    await expect(service.getPutCallRatio()).rejects.toThrow(
      'SmartAPI PCR error: Invalid Token (AG8001)',
    );
  });
});
