/**
 * SmartApiService: candle answers with no rows (local spec, never staged).
 *
 *   cd backend && npx jest src/smartapi/smartapi.service.spec.ts
 *
 * SmartAPI's historical API can say "success" and send no candles
 * (`data: null` or `[]`), as it did for the share-typed index code rows
 * (NSE 26000 "NIFTY"). That used to be silent. These prove that such an
 * answer is logged once per instrument and interval every 10 minutes, is
 * kept 3 s instead of 15 s, and that identical requests still share one
 * broker call. The broker is a fake; every number is local test data on a
 * faked clock.
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { SmartApiService } from './smartapi.service';
import { CandleRequest } from './smartapi.types';

/** Friday 6 Nov 2026, 15:00 IST. */
const T0 = Date.parse('2026-11-06T09:30:00Z');

const NIFTY_CODE: CandleRequest = {
  exchange: 'NSE',
  symboltoken: '26000',
  interval: 'ONE_DAY',
  fromdate: '2026-08-08 15:00',
  todate: '2026-11-06 15:00',
};
const NIFTY_INDEX: CandleRequest = { ...NIFTY_CODE, symboltoken: '99926000' };
const ROWS = [
  ['2026-11-05T00:00:00+05:30', 24400, 24600, 24350, 24536.6, 0],
  ['2026-11-06T00:00:00+05:30', 24540, 24960, 24500, 24938.9, 0],
];

let warn: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  jest.useRealTimers();
});

/** SmartApiService on a fake broker whose candle answer `answer` decides. */
function smartApi(answer: (req: CandleRequest) => unknown) {
  const post = jest.fn((_url: string, req: CandleRequest) =>
    Promise.resolve({ data: answer(req) }),
  );
  const session = { jwtToken: 'jwt', refreshToken: 'r', feedToken: 'f' };
  const redis = {
    client: { get: jest.fn(() => Promise.resolve(JSON.stringify(session))) },
  };
  const config = { get: () => ({ pin: '', clientCode: 'T', totpSecret: '' }) };
  const limiter = { acquire: jest.fn(() => Promise.resolve()) };
  const service = new SmartApiService(
    config as never,
    redis as never,
    { http: { post } } as never,
    limiter as never,
  );
  return { service, post, limiter };
}

const noRowsLines = () =>
  warn.mock.calls
    .map(([m]) => String(m))
    .filter((m) => m.startsWith('SmartAPI candles: no rows'));

describe('SmartApiService.getCandles: answers with no rows', () => {
  it('logs one line with the instrument, interval and range', async () => {
    const { service } = smartApi(() => ({ status: true, data: null }));
    await expect(service.getCandles(NIFTY_CODE)).resolves.toEqual([]);
    expect(noRowsLines()).toEqual([
      'SmartAPI candles: no rows for NSE:26000 ONE_DAY ' +
        '2026-08-08 15:00 to 2026-11-06 15:00 (data null)',
    ]);
  });

  it('logs an instrument and interval at most once every 10 minutes', async () => {
    const { service } = smartApi(() => ({ status: true, data: [] }));
    await service.getCandles(NIFTY_CODE);
    // A minute later: another window, same instrument and interval.
    await jest.advanceTimersByTimeAsync(60_000);
    await service.getCandles({ ...NIFTY_CODE, todate: '2026-11-06 15:01' });
    // Another interval is its own line.
    await service.getCandles({ ...NIFTY_CODE, interval: 'FIVE_MINUTE' });
    expect(noRowsLines()).toEqual([
      'SmartAPI candles: no rows for NSE:26000 ONE_DAY ' +
        '2026-08-08 15:00 to 2026-11-06 15:00 (data [])',
      'SmartAPI candles: no rows for NSE:26000 FIVE_MINUTE ' +
        '2026-08-08 15:00 to 2026-11-06 15:00 (data [])',
    ]);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    await service.getCandles({ ...NIFTY_CODE, todate: '2026-11-06 15:11' });
    expect(noRowsLines()).toHaveLength(3);
  });

  it('keeps an answer with no rows 3 s and one with candles 15 s', async () => {
    const { service, post } = smartApi((req) => ({
      status: true,
      data: req.symboltoken === '99926000' ? ROWS : [],
    }));
    await service.getCandles(NIFTY_CODE);
    await service.getCandles(NIFTY_INDEX);
    expect(post).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(2_000);
    await service.getCandles(NIFTY_CODE);
    await service.getCandles(NIFTY_INDEX);
    expect(post).toHaveBeenCalledTimes(2); // both still cached
    await jest.advanceTimersByTimeAsync(1_500);
    await expect(service.getCandles(NIFTY_CODE)).resolves.toEqual([]);
    await expect(service.getCandles(NIFTY_INDEX)).resolves.toEqual(ROWS);
    expect(post).toHaveBeenCalledTimes(3); // the empty one asked again
    await jest.advanceTimersByTimeAsync(12_000);
    await service.getCandles(NIFTY_INDEX);
    expect(post).toHaveBeenCalledTimes(4); // 15.5 s: the full one too
  });

  it('shares one broker call between a burst of identical requests', async () => {
    const { service, post, limiter } = smartApi(() => ({
      status: true,
      data: ROWS,
    }));
    const burst = await Promise.all(
      Array.from({ length: 6 }, () => service.getCandles(NIFTY_INDEX)),
    );
    expect(burst.every((rows) => rows === burst[0])).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(limiter.acquire).toHaveBeenCalledTimes(1);
    expect(limiter.acquire).toHaveBeenCalledWith('candles');
    expect(noRowsLines()).toEqual([]);
  });

  it("still throws the broker's own error, without a no-rows line", async () => {
    const { service } = smartApi(() => ({
      status: false,
      message: 'Invalid symboltoken',
      errorcode: 'AB1018',
      data: null,
    }));
    await expect(service.getCandles(NIFTY_CODE)).rejects.toThrow(
      'SmartAPI candles error: Invalid symboltoken (AB1018)',
    );
    expect(noRowsLines()).toEqual([]);
  });

  it('logs candles-with-OI answers with no rows the same way', async () => {
    const { service, post } = smartApi(() => ({ status: true, data: null }));
    await expect(
      service.getCandlesWithOI({ ...NIFTY_CODE, exchange: 'NFO', symboltoken: '57000' }),
    ).resolves.toEqual([]);
    expect(post.mock.calls[0][1]).toMatchObject({ oi: true });
    expect(noRowsLines()).toEqual([
      'SmartAPI candles: no rows for NFO:57000 ONE_DAY ' +
        '2026-08-08 15:00 to 2026-11-06 15:00 (data null)',
    ]);
  });
});
