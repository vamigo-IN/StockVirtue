import { CURRENCY_PRICE_MAX, parseTick } from './tick-parser';

/// Local only (never pushed). Currency (exchange type 13) prices come in
/// units of 1e-7 rupee on the socket; every other segment's in paise.

/** A SnapQuote (mode 3) packet: LTP, OHLC, circuits, 52w and depth. */
function snapQuote(exchangeType: number, token: string, units: bigint): Buffer {
  const buf = Buffer.alloc(379);
  buf.writeUInt8(3, 0);
  buf.writeUInt8(exchangeType, 1);
  buf.write(token, 2, 'ascii');
  buf.writeBigInt64LE(1_765_170_000_000n, 35);
  buf.writeBigInt64LE(units, 43); // LTP
  buf.writeBigInt64LE(units, 59); // average traded price
  for (const at of [91, 99, 107, 115]) buf.writeBigInt64LE(units, at);
  for (let i = 0; i < 10; i++) {
    const o = 147 + i * 20;
    buf.writeBigInt64LE(1000n, o + 2);
    buf.writeBigInt64LE(units, o + 10);
    buf.writeInt16LE(3, o + 18);
  }
  for (const at of [347, 355, 363, 371]) buf.writeBigInt64LE(units, at);
  return buf;
}

describe('tick prices per segment', () => {
  it('reads currency in 1e-7 rupee units: USDINR 84.1234', () => {
    const t = parseTick(snapQuote(13, '1170', 841_234_000n))!;
    expect(t.ltp).toBeCloseTo(84.1234, 10);
    for (const v of [
      t.avgTradedPrice,
      t.open,
      t.high,
      t.low,
      t.close,
      t.upperCircuit,
      t.lowerCircuit,
      t.yearHigh,
      t.yearLow,
      t.bids![0].price,
      t.asks![4].price,
    ]) {
      expect(v).toBeCloseTo(84.1234, 10);
    }
  });

  it('a currency option premium of 0.0025 stays 0.0025', () => {
    expect(parseTick(snapQuote(13, '2201', 25_000n))!.ltp).toBeCloseTo(0.0025, 10);
  });

  it('every other segment stays in paise', () => {
    expect(parseTick(snapQuote(1, '2885', 250_050n))!.ltp).toBe(2500.5); // NSE
    expect(parseTick(snapQuote(2, '40001', 12_345n))!.ltp).toBe(123.45); // NFO
    expect(parseTick(snapQuote(5, '453', 7_654_300n))!.ltp).toBe(76543); // MCX
    expect(parseTick(snapQuote(1, '2885', 250_050n))!.bids![0].price).toBe(2500.5);
  });

  it('drops a currency tick whose price would be absurd', () => {
    // A price in paise read in the currency's units would still be tiny; one
    // read 100,000 times too high (as before the fix) is dropped.
    const units = BigInt(CURRENCY_PRICE_MAX) * 10_000_000n;
    expect(parseTick(snapQuote(13, '1170', units))).toBeNull();
    expect(parseTick(snapQuote(13, '1170', units - 1n))).not.toBeNull();
  });
});
