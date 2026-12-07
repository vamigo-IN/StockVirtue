import {
  DepthLevel,
  EXCHANGE_TO_WS_TYPE,
  ParsedTick,
  SubscriptionMode,
} from './tick.types';

// SmartAPI WS V2 binary tick layout. All multi-byte ints are little-endian.
//
//   Header (51 bytes, present in every mode):
//     0     : subscription_mode      (uint8)
//     1     : exchange_type          (uint8)
//     2-26  : token (25b ASCII, NUL-padded)
//     27-34 : sequence_number        (int64)
//     35-42 : exchange_timestamp     (int64, ms epoch)
//     43-50 : last_traded_price      (int64, paise; see PRICE UNITS)
//
//   Mode 2 (Quote) — 123 bytes total:
//     51-58 : last_traded_qty        (int64)
//     59-66 : avg_traded_price       (int64, paise)
//     67-74 : volume_for_day         (int64)
//     75-82 : total_buy_qty          (double)
//     83-90 : total_sell_qty         (double)
//     91-98 : open                   (int64, paise)
//     99-106: high                   (int64, paise)
//    107-114: low                    (int64, paise)
//    115-122: close                  (int64, paise)
//
//   Mode 3 (SnapQuote) — 379 bytes total:
//    123-130: last_traded_timestamp  (int64)
//    131-138: open_interest          (int64)
//    139-146: oi_change_percentage   (int64)
//    147-246: best 5 buy levels  (5 × 20 bytes: flag h, qty q, price q, n_orders h)
//    247-346: best 5 sell levels (same layout)
//    347-354: upper_circuit          (int64, paise)
//    355-362: lower_circuit          (int64, paise)
//    363-370: 52w_high               (int64, paise)
//    371-378: 52w_low                (int64, paise)

// PRICE UNITS. Every price field is in paise, except on the currency
// segment (CDS, exchange type 13), where it is in units of 1e-7 rupee
// (SmartAPI WebSocket 2.0 docs: "For currencies, the int32 price values
// should be divided by 10000000.0 to obtain four decimal places. For
// everything else, the price values should be divided by 100.").
const CURRENCY_WS_TYPE = EXCHANGE_TO_WS_TYPE.CDS;
const CURRENCY_UNITS_PER_RUPEE = 10_000_000;
const PAISE_PER_RUPEE = 100;
/**
 * No currency contract trades anywhere near this many rupees: a currency
 * tick priced above it means the units are off, and it is dropped rather
 * than shown or acted on.
 */
export const CURRENCY_PRICE_MAX = 10_000;

const HEADER_LEN = 51;
const MODE2_LEN = 123;
const MODE3_LEN = 379;
const DEPTH_ROW_LEN = 20;

export function parseTick(buf: Buffer): ParsedTick | null {
  if (buf.length < HEADER_LEN) return null;
  const mode = buf.readUInt8(0) as SubscriptionMode;
  if (mode < 1 || mode > 4) return null;

  const exchangeType = buf.readUInt8(1);
  const rawToken = buf.subarray(2, 27).toString('ascii');
  const token = rawToken.replace(/\0+$/, '').trim();

  const ts = Number(buf.readBigInt64LE(35));
  const unit =
    exchangeType === CURRENCY_WS_TYPE
      ? CURRENCY_UNITS_PER_RUPEE
      : PAISE_PER_RUPEE;
  const price = (offset: number) => Number(buf.readBigInt64LE(offset)) / unit;
  const ltp = price(43);
  if (exchangeType === CURRENCY_WS_TYPE && !(ltp < CURRENCY_PRICE_MAX)) {
    return null;
  }

  const tick: ParsedTick = { mode, exchangeType, token, ltp, ts };

  if (mode >= 2 && buf.length >= MODE2_LEN) {
    tick.lastTradedQty = Number(buf.readBigInt64LE(51));
    tick.avgTradedPrice = price(59);
    tick.volume = Number(buf.readBigInt64LE(67));
    tick.open = price(91);
    tick.high = price(99);
    tick.low = price(107);
    tick.close = price(115);
  }

  if (mode >= 3 && buf.length >= MODE3_LEN) {
    tick.openInterest = Number(buf.readBigInt64LE(131));
    tick.bids = parseDepth(buf, 147, unit);
    tick.asks = parseDepth(buf, 247, unit);
    tick.upperCircuit = price(347);
    tick.lowerCircuit = price(355);
    tick.yearHigh = price(363);
    tick.yearLow = price(371);
  }

  return tick;
}

function parseDepth(
  buf: Buffer,
  baseOffset: number,
  unit: number,
): DepthLevel[] {
  const levels: DepthLevel[] = [];
  for (let i = 0; i < 5; i++) {
    const o = baseOffset + i * DEPTH_ROW_LEN;
    // bytes o..o+1 are the buy/sell flag — we already know from baseOffset
    const quantity = Number(buf.readBigInt64LE(o + 2));
    const price = Number(buf.readBigInt64LE(o + 10)) / unit;
    const orders = buf.readInt16LE(o + 18);
    levels.push({ quantity, price, orders });
  }
  return levels;
}
