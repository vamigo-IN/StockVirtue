import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { computeFees } from '../common/fees';
import { paiseToRupees, rupeesToPaise } from '../common/money';
import { intradayNote, NOTE_QTY } from './contract-note';
import { MarketDataService } from './market-data.service';

/**
 * The home page's worked contract note must charge exactly what the app's
 * order engine charges (orders.service.ts: notional = rupeesToPaise(price)
 * × qty, fees = computeFees(...).total, a BUY debits notional + fees, a
 * SELL credits notional − fees).
 */
describe('intradayNote: the app’s own charges', () => {
  it('matches a hand-checked note: 20 shares, ₹1,598.00 → ₹1,612.40 on NSE', () => {
    // Worked by hand from common/fees.ts (EQUITY, intraday), in paise:
    //  buy  3,196,000: brokerage 958, exchange 94, SEBI 3, stamp 95, GST 189
    //  sell 3,224,800: brokerage 967, STT 806, exchange 95, SEBI 3, GST 191
    expect(intradayNote('NSE', 1598, 1612.4, 20)).toEqual({
      qty: 20,
      product: 'INTRADAY',
      buy: { price: 1598, value: 31960 },
      sell: { price: 1612.4, value: 32248 },
      charges: {
        brokerage: 19.25,
        stt: 8.06,
        exchangeAndSebi: 1.95,
        stampDuty: 0.95,
        gst: 3.8,
        total: 34.01,
      },
      net: 253.99,
    });
  });

  it('equals computeFees leg by leg and the engine’s balance change', () => {
    const cases: [string, number, number, number][] = [
      ['NSE', 760, 783.9, 20],
      ['NSE', 1315.9, 1309.35, 20],
      ['BSE', 2502, 2511.15, 20],
      ['NSE', 141234.55, 140990.05, 3], // brokerage at its ₹20 cap
      ['NSE', 12.35, 12.4, 1000],
    ];
    for (const [exchange, buy, sell, qty] of cases) {
      const note = intradayNote(exchange, buy, sell, qty);
      const buyP = rupeesToPaise(buy) * BigInt(qty);
      const sellP = rupeesToPaise(sell) * BigInt(qty);
      const leg = (side: 'BUY' | 'SELL', notionalP: bigint) =>
        computeFees({ side, exchange, notionalP, intraday: true, segment: 'EQUITY' });
      const b = leg('BUY', buyP);
      const s = leg('SELL', sellP);
      expect(note.charges).toEqual({
        brokerage: paiseToRupees(b.brokerage + s.brokerage),
        stt: paiseToRupees(b.stt + s.stt),
        exchangeAndSebi: paiseToRupees(b.exchange + b.sebi + s.exchange + s.sebi),
        stampDuty: paiseToRupees(b.stampDuty + s.stampDuty),
        gst: paiseToRupees(b.gst + s.gst),
        total: paiseToRupees(b.total + s.total),
      });
      // The lines add up to the total, to the paisa.
      const c = note.charges;
      expect(
        Math.round((c.brokerage + c.stt + c.exchangeAndSebi + c.stampDuty + c.gst) * 100),
      ).toBe(Math.round(c.total * 100));
      // The engine: BUY debits notional + fees, SELL credits notional − fees.
      let balanceP = 1_000_000_00n;
      balanceP -= buyP + b.total;
      balanceP += sellP - s.total;
      expect(note.net).toBe(paiseToRupees(balanceP - 1_000_000_00n));
      expect(note.buy.value).toBe(paiseToRupees(buyP));
      expect(note.sell.value).toBe(paiseToRupees(sellP));
    }
  });
});

describe('MarketDataService.contractNote', () => {
  // Wed 4 Nov 2026, 11:30 IST: NSE open.
  const NOW = Date.parse('2026-11-04T06:00:00Z');
  const hdfc = {
    inst: {
      id: 'i-hdfc',
      kind: 'STOCK',
      exchange: 'NSE',
      symbol: 'HDFCBANK',
      name: 'HDFC Bank',
      unit: null,
      position: 1,
      inTicker: true,
    },
    point: {
      ltp: 1612.4,
      open: 1598,
      high: 1620,
      low: 1590,
      prevClose: 1600,
      volume: 0,
      ts: NOW - 2_000,
    },
    contract: null,
  };
  const nifty = {
    ...hdfc,
    inst: { ...hdfc.inst, id: 'i-nifty', kind: 'INDEX', symbol: 'NIFTY', name: 'Nifty 50' },
  };

  function data(right: 'LIVE' | 'DELAYED' | 'EOD' | 'OFF', now = NOW) {
    return new MarketDataService(
      {} as never, // prisma
      { all: () => [hdfc, nifty], delayed: () => null } as never,
      {
        source: () =>
          Promise.resolve({
            webRight: right,
            appRight: right,
            delayMinutes: 15,
            attribution: 'Test data',
          }),
      } as never,
      {} as never, // cache: no broker call here
      {} as never,
      {} as never,
      { getCachedHolidayDates: () => new Set<string>() } as never,
      {} as never,
      {} as never,
      { now: () => now },
    );
  }

  it('prices the quote’s open and last price with the engine’s charges', async () => {
    const note = await data('LIVE').contractNote('web', 'NSE:HDFCBANK');
    expect(note).toEqual({
      available: true,
      label: 'LIVE',
      asOf: new Date(NOW - 2_000).toISOString(),
      attribution: 'Test data',
      data: {
        ref: 'NSE:HDFCBANK',
        symbol: 'HDFCBANK',
        name: 'HDFC Bank',
        exchange: 'NSE',
        ...intradayNote('NSE', 1598, 1612.4, NOTE_QTY),
      },
    });
    expect(note.data?.net).toBe(253.99);
  });

  it('is an end-of-day note on a closed market', async () => {
    const evening = Date.parse('2026-11-04T13:00:00Z'); // 6:30 pm IST
    const note = await data('LIVE', evening).contractNote('web', 'NSE:HDFCBANK');
    expect(note.available).toBe(true);
    expect(note.label).toBe('EOD');
  });

  it('says nothing under OFF or EOD rights in session, and 404s an unknown stock', async () => {
    await expect(data('OFF').contractNote('web', 'NSE:HDFCBANK')).resolves.toMatchObject({
      available: false,
      reason: 'rights',
      data: null,
    });
    // EOD rights while NSE is open show only the previous close: no open.
    await expect(data('EOD').contractNote('web', 'NSE:HDFCBANK')).resolves.toMatchObject({
      available: false,
      reason: 'rights',
      data: null,
    });
    await expect(data('LIVE').contractNote('web', 'NSE:NIFTY')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(data('LIVE').contractNote('web', 'NSE:TCS')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
