/**
 * Puts back derivative positions that an expiry run closed before their
 * contract expired. Changes nothing unless given --apply.
 *
 *   node dist/cli/restore-early-settlements.js                  (dry run)
 *   node dist/cli/restore-early-settlements.js --apply          (restores)
 *   node dist/cli/restore-early-settlements.js --since=2026-12-07
 *
 * 8 Dec 2026: Monday's settlement run, made up after midnight at the first
 * start with the fills queue, took the clock's date and closed every
 * contract expiring that Tuesday at Monday's close (since fixed in
 * expiry-settlement.service.ts). This undoes those closes, so the positions
 * trade on and settle at their real expiry.
 *
 * An expiry close is early when its order was made before its contract's
 * close on the expiry day: 15:30 IST on NFO/BFO/CDS, 23:30 IST on MCX/NCO.
 * The expiry day comes from the trading symbol (NIFTY08DEC2626000CE).
 * --since (an IST date, 2026-12-07 by default) limits the search to expiry
 * orders made from that day on.
 *
 * Each restore runs in its own transaction with the account locked, and
 * undoes exactly what the engine's close did:
 *   - option or other full-value long (a SELL): the sale proceeds leave the
 *     balance again and its fees come back;
 *   - futures long on margin (a SELL): the booked P&L is taken back and the
 *     margin is blocked again;
 *   - legacy short (a BUY): the cover's cost comes back and the margin is
 *     blocked again.
 * The position gets its quantity back (a close never changes the average
 * price), its booked P&L drops the close's, and the close order becomes
 * CANCELLED with a note, so P&L, trade summaries and money-check stop
 * counting it.
 *
 * Only clean cases are restored. These are listed for a manual look:
 *   - the position traded again, or has orders waiting, since the close;
 *   - the account no longer has the cash or margin the position needs;
 *   - the contract has already closed (put back now, nothing would settle
 *     it at its real price).
 * Intraday positions stay closed: the square-off closes them at the end of
 * their day anyway.
 *
 * Safe to repeat: a restored close is no longer FILLED, so a second run skips
 * it. Run money-check before and after. Prints user ids only: no names,
 * emails or phone numbers. Exit code 0 when nothing is left for a manual
 * look, 1 otherwise.
 */
import {
  OrderOrigin,
  OrderProduct,
  OrderSide,
  OrderStatus,
  Prisma,
  PrismaClient,
  type Order,
  type Position,
  type Wallet,
} from '@prisma/client';
import { config as loadEnv } from 'dotenv';
import { futuresMarginP, requiredMarginP } from '../common/margin';
import { createPrismaAdapter } from '../prisma/prisma-adapter';

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

const MONTHS: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

/** Minutes after midnight IST when a segment's expiring contracts stop. */
const CLOSE_MIN_IST: Record<string, number> = {
  NFO: 15 * 60 + 30,
  BFO: 15 * 60 + 30,
  CDS: 15 * 60 + 30,
  MCX: 23 * 60 + 30,
  NCO: 23 * 60 + 30,
};

export const DEFAULT_SINCE = '2026-12-07';

/** Written on each restored close order (rejectReason). */
export const REVERSED_NOTE =
  'Reversed: this expiry close ran before the contract expired, so the position was put back.';

/** The expiry day (YYYY-MM-DD) in a derivative's trading symbol. */
export function expiryDayOf(tradingsymbol: string): string | null {
  for (let i = 0; i + 7 <= tradingsymbol.length; i++) {
    const m = /^(\d{2})([A-Z]{3})(\d{2})/.exec(tradingsymbol.slice(i));
    if (!m || MONTHS[m[2]] === undefined) continue;
    const month = String(MONTHS[m[2]] + 1).padStart(2, '0');
    return `20${m[3]}-${month}-${m[1]}`;
  }
  return null;
}

/** When `exchange`'s contracts expiring on `day` (YYYY-MM-DD) stop. */
export function contractCloseAt(exchange: string, day: string): Date | null {
  const minutes = CLOSE_MIN_IST[exchange];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (minutes === undefined || !m) return null;
  const midnightUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(midnightUtc + minutes * 60_000 - IST_OFFSET_MS);
}

/** What undoing one close does to its position and account. */
export interface Undo {
  kind: 'long' | 'futures' | 'short';
  /** The position's quantity once restored (negative for a short). */
  quantity: number;
  /** Its blocked margin once restored. */
  marginP: bigint;
  /** Its booked P&L once restored. */
  realizedPnLP: bigint;
  /** Change to the account's balance. */
  balanceDeltaP: bigint;
  /** Change to the account's blocked margin. */
  marginDeltaP: bigint;
}

/**
 * The exact inverse of the engine's close (orders.service placeMarket and
 * settleAtPrice). The position's average price is what it opened at, so the
 * margin re-blocked is what the engine blocks for that size at that price.
 */
export function undoOf(
  close: Pick<
    Order,
    'side' | 'quantity' | 'fillPriceP' | 'feesP' | 'symbol' | 'exchange'
  > & { fillPriceP: bigint },
  position: Pick<
    Position,
    'avgPriceP' | 'marginP' | 'realizedPnLP' | 'leveraged'
  >,
): Undo {
  const q = BigInt(close.quantity);
  const notionalP = close.fillPriceP * q;
  if (close.side === OrderSide.BUY) {
    // Covered a short: paid notional + fees, released the margin.
    const realizedP = (position.avgPriceP - close.fillPriceP) * q - close.feesP;
    const marginP = requiredMarginP(
      close.quantity,
      position.avgPriceP,
      close.symbol,
    );
    return {
      kind: 'short',
      quantity: -close.quantity,
      marginP: position.marginP + marginP,
      realizedPnLP: position.realizedPnLP - realizedP,
      balanceDeltaP: notionalP + close.feesP,
      marginDeltaP: marginP,
    };
  }
  if (position.leveraged) {
    // Closed a futures long on margin: booked the P&L, unblocked the margin.
    const realizedP = (close.fillPriceP - position.avgPriceP) * q - close.feesP;
    const marginP = futuresMarginP(
      position.avgPriceP * q,
      close.exchange,
      close.symbol,
    );
    return {
      kind: 'futures',
      quantity: close.quantity,
      marginP: position.marginP + marginP,
      realizedPnLP: position.realizedPnLP - realizedP,
      balanceDeltaP: -realizedP,
      marginDeltaP: marginP,
    };
  }
  // Sold a full-value long: the proceeds, less fees, came into the balance.
  const realizedP = (close.fillPriceP - position.avgPriceP) * q - close.feesP;
  return {
    kind: 'long',
    quantity: close.quantity,
    marginP: position.marginP,
    realizedPnLP: position.realizedPnLP - realizedP,
    balanceDeltaP: -(notionalP - close.feesP),
    marginDeltaP: 0n,
  };
}

export interface RestoreLine {
  orderId: string;
  userId: string;
  /** "NFO:NIFTY08DEC2626000CE DELIVERY" */
  instrument: string;
  side: OrderSide;
  quantity: number;
  fillPriceP: bigint | null;
  closedAt: Date;
  undo?: Undo;
  /** Why it was left alone (manual, failed). */
  reason?: string;
}

export interface RestoreReport {
  /** Early closes found (restored or not). */
  found: number;
  /** Restored (or, on a dry run, would be). */
  restore: RestoreLine[];
  /** Intraday positions, left closed. */
  intraday: RestoreLine[];
  /** Left alone for a manual look. */
  manual: RestoreLine[];
  /** A restore that failed (nothing changed for it). */
  failed: RestoreLine[];
}

/** Raised inside a transaction to leave a close alone (rolls back). */
class Skip extends Error {}

export async function restoreEarlySettlements(
  prisma: PrismaClient,
  opts: { apply: boolean; since: Date; now: Date },
): Promise<RestoreReport> {
  const report: RestoreReport = {
    found: 0,
    restore: [],
    intraday: [],
    manual: [],
    failed: [],
  };
  const closes = await prisma.order.findMany({
    where: {
      origin: OrderOrigin.EXPIRY,
      status: OrderStatus.FILLED,
      createdAt: { gte: opts.since },
    },
    orderBy: { createdAt: 'asc' },
  });

  const early: { close: Order; closeAt: Date }[] = [];
  for (const close of closes) {
    const day = expiryDayOf(close.tradingsymbol);
    const closeAt = day ? contractCloseAt(close.exchange, day) : null;
    if (!closeAt) {
      report.manual.push(
        lineOf(close, "couldn't read the contract's expiry from its symbol"),
      );
      continue;
    }
    if (close.createdAt < closeAt) early.push({ close, closeAt });
  }
  report.found = early.length;

  const perPosition = new Map<string, number>();
  for (const { close } of early) {
    const k = keyOf(close);
    perPosition.set(k, (perPosition.get(k) ?? 0) + 1);
  }

  for (const { close, closeAt } of early) {
    if (close.product === OrderProduct.INTRADAY) {
      report.intraday.push(lineOf(close));
      continue;
    }
    if ((perPosition.get(keyOf(close)) ?? 0) > 1) {
      report.manual.push(
        lineOf(close, 'the position was closed early more than once'),
      );
      continue;
    }
    if (opts.now >= closeAt) {
      report.manual.push(
        lineOf(close, 'too late: the contract has already closed'),
      );
      continue;
    }
    try {
      const undo = await prisma.$transaction(
        (tx) => restoreOne(tx, close, opts.apply),
        { maxWait: 10_000, timeout: 30_000 },
      );
      if (undo) report.restore.push({ ...lineOf(close), undo });
    } catch (err) {
      if (err instanceof Skip) {
        report.manual.push(lineOf(close, err.message));
      } else {
        report.failed.push(lineOf(close, (err as Error).message));
      }
    }
  }
  return report;
}

/** Checks one close and (with apply) undoes it. Null: already restored. */
async function restoreOne(
  tx: Prisma.TransactionClient,
  found: Order,
  apply: boolean,
): Promise<Undo | null> {
  // Lock the account first, as the engine does, so no fill can move it
  // between these checks and the writes.
  const wallets = await tx.$queryRaw<Wallet[]>`
    SELECT * FROM "wallets" WHERE "userId" = ${found.userId} FOR UPDATE`;
  const wallet = wallets[0];
  if (!wallet) throw new Skip('the account has no wallet');
  const close = await tx.order.findUnique({ where: { id: found.id } });
  if (!close || close.status !== OrderStatus.FILLED) return null;
  if (close.fillPriceP === null || close.quantity <= 0) {
    throw new Skip('the close has no fill price');
  }

  const key = {
    userId: close.userId,
    symboltoken: close.symboltoken,
    exchange: close.exchange,
    product: close.product,
  };
  const position = await tx.position.findUnique({
    where: { userId_symboltoken_exchange_product: key },
  });
  if (!position) throw new Skip('the position is gone');
  if (position.quantity !== 0 || position.reservedQty !== 0) {
    throw new Skip('the position has changed since the close');
  }
  const others = await tx.order.findMany({ where: key });
  const since = others.filter(
    (o) =>
      o.id !== close.id &&
      (o.status === OrderStatus.PENDING ||
        (o.status === OrderStatus.FILLED &&
          (o.createdAt >= close.createdAt ||
            (o.filledAt !== null && o.filledAt >= close.createdAt)))),
  );
  if (since.length > 0) {
    throw new Skip('the contract was traded again, or has orders waiting');
  }
  if (close.side === OrderSide.SELL && close.leveraged !== position.leveraged) {
    throw new Skip("the close and the position don't agree on margin");
  }

  const undo = undoOf({ ...close, fillPriceP: close.fillPriceP }, position);
  const balanceP = wallet.balanceP + undo.balanceDeltaP;
  const marginReservedP = wallet.marginReservedP + undo.marginDeltaP;
  if (
    undo.kind !== 'long' &&
    undo.balanceDeltaP > 0n &&
    wallet.balanceP === 0n
  ) {
    // A loss bigger than the balance may have been written off at zero;
    // the exact balance before the close can't be known.
    throw new Skip('the close emptied the balance');
  }
  if (balanceP < 0n || balanceP - wallet.reservedP - marginReservedP < 0n) {
    throw new Skip(
      'not enough free cash in the account now ' +
        `(needs ${rupees(-(undo.balanceDeltaP - undo.marginDeltaP))}, has ` +
        `${rupees(wallet.balanceP - wallet.reservedP - wallet.marginReservedP)})`,
    );
  }
  if (!apply) return undo;

  await tx.position.update({
    where: { id: position.id },
    data: {
      quantity: undo.quantity,
      marginP: undo.marginP,
      realizedPnLP: undo.realizedPnLP,
    },
  });
  await tx.wallet.update({
    where: { userId: close.userId },
    data: { balanceP, marginReservedP },
  });
  await tx.order.update({
    where: { id: close.id },
    data: { status: OrderStatus.CANCELLED, rejectReason: REVERSED_NOTE },
  });
  return undo;
}

function keyOf(o: Order): string {
  return `${o.userId}|${o.symboltoken}|${o.exchange}|${o.product}`;
}

function lineOf(o: Order, reason?: string): RestoreLine {
  return {
    orderId: o.id,
    userId: o.userId,
    instrument: `${o.exchange}:${o.tradingsymbol} ${o.product}`,
    side: o.side,
    quantity: o.quantity,
    fillPriceP: o.fillPriceP,
    closedAt: o.createdAt,
    ...(reason ? { reason } : {}),
  };
}

export function rupees(p: bigint): string {
  const a = p < 0n ? -p : p;
  return `${p < 0n ? '-' : ''}₹${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

function signed(p: bigint): string {
  return p > 0n ? `+${rupees(p)}` : rupees(p);
}

function istTime(d: Date): string {
  return `${new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ')} IST`;
}

function describeLine(l: RestoreLine): string {
  const price = l.fillPriceP === null ? '?' : rupees(l.fillPriceP);
  return (
    `  user ${l.userId}  ${l.instrument}  ${l.side} ${l.quantity} @ ${price}, ` +
    `closed ${istTime(l.closedAt)}  (order ${l.orderId})`
  );
}

export function formatReport(report: RestoreReport, apply: boolean): string[] {
  const out: string[] = [];
  out.push(`Early expiry closes found: ${report.found}`);
  out.push('');
  out.push(
    `${apply ? 'Restored' : 'Would restore'} (${report.restore.length}):`,
  );
  for (const l of report.restore) {
    const u = l.undo;
    out.push(describeLine(l));
    if (!u) continue;
    out.push(
      `      → back to ${u.quantity > 0 ? '+' : ''}${u.quantity}, ` +
        `balance ${signed(u.balanceDeltaP)}, margin ${signed(u.marginDeltaP)}`,
    );
  }
  out.push('');
  out.push(`Intraday, left closed (${report.intraday.length}):`);
  for (const l of report.intraday) out.push(describeLine(l));
  out.push('');
  out.push(`Needs a manual look (${report.manual.length}):`);
  for (const l of report.manual) {
    out.push(describeLine(l));
    out.push(`      ${l.reason}`);
  }
  if (report.failed.length > 0) {
    out.push('');
    out.push(`Failed, nothing changed (${report.failed.length}):`);
    for (const l of report.failed) {
      out.push(describeLine(l));
      out.push(`      ${l.reason}`);
    }
  }
  return out;
}

async function main(): Promise<void> {
  // Prisma 7 no longer reads .env by itself (run this from backend/).
  loadEnv({ quiet: true });
  const apply = process.argv.includes('--apply');
  const sinceArg =
    process.argv.find((a) => a.startsWith('--since='))?.slice(8) ??
    DEFAULT_SINCE;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sinceArg)) {
    console.error('--since takes an IST date, like --since=2026-12-07');
    process.exitCode = 1;
    return;
  }
  const since = new Date(Date.parse(`${sinceArg}T00:00:00Z`) - IST_OFFSET_MS);
  const prisma = new PrismaClient({ adapter: createPrismaAdapter() });
  try {
    const report = await restoreEarlySettlements(prisma, {
      apply,
      since,
      now: new Date(),
    });
    console.log(
      `Restore early expiry closes since ${sinceArg} (IST), ` +
        `${new Date().toISOString()}${apply ? '' : ' (dry run: nothing changed)'}\n`,
    );
    for (const line of formatReport(report, apply)) console.log(line);
    if (!apply && report.restore.length > 0) {
      console.log('\nRun again with --apply to restore them.');
    }
    process.exitCode =
      report.manual.length + report.failed.length === 0 ? 0 : 1;
  } catch (err) {
    console.error(`Restore failed: ${(err as Error).message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) void main();
