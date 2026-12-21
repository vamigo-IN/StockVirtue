/**
 * Read-only check of every account's held cash, margin and shares against
 * its orders. Changes nothing.
 *
 *   node dist/cli/money-check.js           (up to 50 rows per check)
 *   node dist/cli/money-check.js --all     (every row)
 *
 * Run it from backend/, ideally while the market is closed. It reads one
 * consistent snapshot, but an order filling during market hours can still
 * show up as a gap.
 *
 * Until the peak-hour fixes, two ticks close together could fill the same
 * order twice, and a trailing stop-loss BUY could release its cash hold
 * twice. Each leaves a mark that these checks find:
 *
 *   1. Cash held for buy orders: wallets.reservedP should equal what the
 *      account's PENDING BUY orders hold (cashReservedP, or threshold ×
 *      quantity on orders placed before that column existed).
 *   2. Margin held: wallets.marginReservedP should equal the margin its
 *      positions hold plus what its PENDING short-opening orders hold.
 *   3. Shares held for sell orders: positions.reservedQty should equal the
 *      quantity of the PENDING SELL orders that close it.
 *   4. Position size: positions.quantity should equal the account's FILLED
 *      BUY quantity minus its FILLED SELL quantity in that instrument, plus
 *      the shares splits and bonuses added (corporate_action_entries). Too
 *      much or too little points to a double fill (or to a position changed
 *      outside the order flow, such as seeded test data).
 *   5. Currency fills in the wrong units: until the currency fix, a resting
 *      currency (CDS) order filled at the socket's price, which came in other
 *      units than every other segment's and read about 100,000 times too
 *      high. A FILLED currency order above ₹10,000 a unit filled that way
 *      (no currency contract trades anywhere near it).
 *
 * Prints user ids only: no names, emails or phone numbers. Exit code 0 when
 * everything matches, 1 when a check finds a gap (or the check fails).
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';
import { createPrismaAdapter } from '../prisma/prisma-adapter';

/** A gap in one account's (or one position's) held amount. */
export interface Gap {
  userId: string;
  /** "NSE:RELIANCE-EQ DELIVERY" on position checks. */
  instrument?: string;
  /** What the account holds now (paise, or shares). */
  held: bigint;
  /** What its orders say it should hold. */
  expected: bigint;
  /** Orders behind `expected`. */
  orders: number;
}

/** A filled order whose price can't be right (check 5). */
export interface BadFill {
  orderId: string;
  userId: string;
  /** "CDS:USDINR26DECFUT DELIVERY" */
  instrument: string;
  side: string;
  quantity: number;
  fillPriceP: bigint;
  filledAt: Date | null;
}

export interface MoneyCheckReport {
  cash: Gap[];
  margin: Gap[];
  sellShares: Gap[];
  positions: Gap[];
  currencyFills: BadFill[];
}

/** No currency contract trades anywhere near ₹10,000 a unit. */
export const CURRENCY_FILL_MAX_P = 10_000n * 100n;

interface UserRow {
  userId: string;
  held: bigint;
  expected: bigint;
  orders: number;
}

interface PositionRow extends UserRow {
  exchange: string;
  tradingsymbol: string;
  product: string;
}

const CASH_SQL = Prisma.sql`
  WITH pending AS (
    SELECT "userId",
           SUM(CASE
                 WHEN "cashReservedP" > 0 THEN "cashReservedP"
                 WHEN "type" IN ('LIMIT', 'MARKET', 'STOP_LOSS_LIMIT')
                   THEN COALESCE("limitPriceP", 0) * "quantity"
                 ELSE COALESCE("triggerPriceP", 0) * "quantity"
               END)::bigint AS expected,
           COUNT(*)::int AS orders
      FROM "orders"
     WHERE "status" = 'PENDING' AND "side" = 'BUY'
     GROUP BY "userId"
  )
  SELECT w."userId",
         w."reservedP" AS held,
         COALESCE(p.expected, 0)::bigint AS expected,
         COALESCE(p.orders, 0)::int AS orders
    FROM "wallets" w
    LEFT JOIN pending p ON p."userId" = w."userId"
   WHERE w."reservedP" <> COALESCE(p.expected, 0)
   ORDER BY ABS(w."reservedP" - COALESCE(p.expected, 0)) DESC`;

const MARGIN_SQL = Prisma.sql`
  WITH held_by_positions AS (
    SELECT "userId", SUM("marginP")::bigint AS margin
      FROM "positions"
     GROUP BY "userId"
  ),
  held_by_orders AS (
    SELECT "userId", SUM("reservedMarginP")::bigint AS margin,
           COUNT(*)::int AS orders
      FROM "orders"
     WHERE "status" = 'PENDING' AND "reservedMarginP" <> 0
     GROUP BY "userId"
  )
  SELECT w."userId",
         w."marginReservedP" AS held,
         (COALESCE(hp.margin, 0) + COALESCE(ho.margin, 0))::bigint AS expected,
         COALESCE(ho.orders, 0)::int AS orders
    FROM "wallets" w
    LEFT JOIN held_by_positions hp ON hp."userId" = w."userId"
    LEFT JOIN held_by_orders ho ON ho."userId" = w."userId"
   WHERE w."marginReservedP" <> COALESCE(hp.margin, 0) + COALESCE(ho.margin, 0)
   ORDER BY ABS(w."marginReservedP" - COALESCE(hp.margin, 0) - COALESCE(ho.margin, 0)) DESC`;

const SELL_SHARES_SQL = Prisma.sql`
  WITH pending AS (
    SELECT "userId", "symboltoken", "exchange", "product",
           MAX("tradingsymbol") AS tradingsymbol,
           SUM("quantity")::bigint AS qty,
           COUNT(*)::int AS orders
      FROM "orders"
     WHERE "status" = 'PENDING' AND "side" = 'SELL' AND NOT "shortIntent"
     GROUP BY "userId", "symboltoken", "exchange", "product"
  )
  SELECT COALESCE(p."userId", o."userId") AS "userId",
         COALESCE(p."exchange", o."exchange") AS exchange,
         COALESCE(p."tradingsymbol", o.tradingsymbol) AS tradingsymbol,
         COALESCE(p."product", o."product")::text AS product,
         COALESCE(p."reservedQty", 0)::bigint AS held,
         COALESCE(o.qty, 0)::bigint AS expected,
         COALESCE(o.orders, 0)::int AS orders
    FROM "positions" p
    FULL OUTER JOIN pending o
      ON o."userId" = p."userId" AND o."symboltoken" = p."symboltoken"
     AND o."exchange" = p."exchange" AND o."product" = p."product"
   WHERE COALESCE(p."reservedQty", 0) <> COALESCE(o.qty, 0)
   ORDER BY ABS(COALESCE(p."reservedQty", 0) - COALESCE(o.qty, 0)) DESC`;

const POSITIONS_SQL = Prisma.sql`
  WITH changes AS (
    SELECT "userId", "symboltoken", "exchange", "product", "tradingsymbol",
           CASE WHEN "side" = 'BUY' THEN "quantity" ELSE -"quantity" END AS qty,
           1 AS orders
      FROM "orders"
     WHERE "status" = 'FILLED'
    UNION ALL
    SELECT "userId", "symboltoken", "exchange", "product", NULL,
           "qtyAfter" - "qtyBefore", 0
      FROM "corporate_action_entries"
  ),
  filled AS (
    SELECT "userId", "symboltoken", "exchange", "product",
           MAX("tradingsymbol") AS tradingsymbol,
           SUM(qty)::bigint AS qty,
           SUM(orders)::int AS orders
      FROM changes
     GROUP BY "userId", "symboltoken", "exchange", "product"
  )
  SELECT COALESCE(p."userId", f."userId") AS "userId",
         COALESCE(p."exchange", f."exchange") AS exchange,
         COALESCE(p."tradingsymbol", f.tradingsymbol) AS tradingsymbol,
         COALESCE(p."product", f."product")::text AS product,
         COALESCE(p."quantity", 0)::bigint AS held,
         COALESCE(f.qty, 0)::bigint AS expected,
         COALESCE(f.orders, 0)::int AS orders
    FROM "positions" p
    FULL OUTER JOIN filled f
      ON f."userId" = p."userId" AND f."symboltoken" = p."symboltoken"
     AND f."exchange" = p."exchange" AND f."product" = p."product"
   WHERE COALESCE(p."quantity", 0) <> COALESCE(f.qty, 0)
   ORDER BY ABS(COALESCE(p."quantity", 0) - COALESCE(f.qty, 0)) DESC`;

const CURRENCY_FILLS_SQL = Prisma.sql`
  SELECT "id" AS "orderId", "userId",
         "exchange" || ':' || "tradingsymbol" || ' ' || "product"::text AS instrument,
         "side"::text AS side,
         "quantity",
         "fillPriceP",
         "filledAt"
    FROM "orders"
   WHERE "status" = 'FILLED' AND "exchange" = 'CDS'
     AND "fillPriceP" > ${Prisma.raw(String(CURRENCY_FILL_MAX_P))}
   ORDER BY "filledAt" DESC NULLS LAST`;

const positionGap = (r: PositionRow): Gap => ({
  userId: r.userId,
  instrument: `${r.exchange}:${r.tradingsymbol} ${r.product}`,
  held: r.held,
  expected: r.expected,
  orders: r.orders,
});

/** Runs the five checks in one consistent, read-only snapshot. */
export async function moneyCheck(
  prisma: PrismaClient,
): Promise<MoneyCheckReport> {
  const [cash, margin, sellShares, positions, currencyFills] =
    await prisma.$transaction(
      [
        prisma.$queryRaw<UserRow[]>(CASH_SQL),
        prisma.$queryRaw<UserRow[]>(MARGIN_SQL),
        prisma.$queryRaw<PositionRow[]>(SELL_SHARES_SQL),
        prisma.$queryRaw<PositionRow[]>(POSITIONS_SQL),
        prisma.$queryRaw<BadFill[]>(CURRENCY_FILLS_SQL),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  return {
    cash,
    margin,
    sellShares: sellShares.map(positionGap),
    positions: positions.map(positionGap),
    currencyFills,
  };
}

/** Paise as rupees: 123456n → "₹1,234.56", -5n → "-₹0.05". */
export function rupees(paise: bigint): string {
  const sign = paise < 0n ? '-' : '';
  const abs = paise < 0n ? -paise : paise;
  const whole = (abs / 100n).toLocaleString('en-IN');
  const cents = String(abs % 100n).padStart(2, '0');
  return `${sign}₹${whole}.${cents}`;
}

function section(
  title: string,
  gaps: Gap[],
  unit: (v: bigint) => string,
  limit: number,
): string[] {
  if (gaps.length === 0) return [`${title}: all match.`, ''];
  const total = gaps.reduce((s, g) => s + (g.held - g.expected), 0n);
  const lines = [
    `${title}: ${gaps.length} don't match (held minus expected, summed: ${unit(total)}).`,
  ];
  for (const g of gaps.slice(0, limit)) {
    const what = g.instrument ? ` ${g.instrument}` : '';
    lines.push(
      `  user ${g.userId}${what}: holds ${unit(g.held)}, orders say ` +
        `${unit(g.expected)} (${g.orders} order${g.orders === 1 ? '' : 's'}), ` +
        `gap ${unit(g.held - g.expected)}`,
    );
  }
  if (gaps.length > limit) {
    lines.push(`  … and ${gaps.length - limit} more (run with --all).`);
  }
  lines.push('');
  return lines;
}

const shares = (v: bigint) => `${v} shares`;

function badFills(title: string, fills: BadFill[], limit: number): string[] {
  if (fills.length === 0) return [`${title}: none.`, ''];
  const lines = [`${title}: ${fills.length} order(s).`];
  for (const f of fills.slice(0, limit)) {
    lines.push(
      `  order ${f.orderId}, user ${f.userId}, ${f.instrument}: ${f.side} ` +
        `${f.quantity} at ${rupees(f.fillPriceP)}` +
        (f.filledAt ? ` on ${f.filledAt.toISOString()}` : ''),
    );
  }
  if (fills.length > limit) {
    lines.push(`  … and ${fills.length - limit} more (run with --all).`);
  }
  lines.push('');
  return lines;
}

/** The report as text lines. */
export function formatReport(r: MoneyCheckReport, limit: number): string[] {
  return [
    ...section('1. Cash held for buy orders', r.cash, rupees, limit),
    ...section('2. Margin held', r.margin, rupees, limit),
    ...section('3. Shares held for sell orders', r.sellShares, shares, limit),
    ...section(
      '4. Position sizes vs filled orders',
      r.positions,
      shares,
      limit,
    ),
    ...badFills(
      '5. Currency orders filled in the wrong units',
      r.currencyFills,
      limit,
    ),
  ];
}

async function main(): Promise<void> {
  // Prisma 7 no longer reads .env by itself (run this from backend/).
  loadEnv({ quiet: true });
  const limit = process.argv.includes('--all') ? Infinity : 50;
  const prisma = new PrismaClient({ adapter: createPrismaAdapter() });
  try {
    const report = await moneyCheck(prisma);
    console.log(`Money check, ${new Date().toISOString()} (read only)\n`);
    for (const line of formatReport(report, limit)) console.log(line);
    const gaps =
      report.cash.length +
      report.margin.length +
      report.sellShares.length +
      report.positions.length +
      report.currencyFills.length;
    console.log(gaps === 0 ? 'Everything matches.' : `${gaps} gap(s) found.`);
    process.exitCode = gaps === 0 ? 0 : 1;
  } catch (err) {
    console.error(`Money check failed: ${(err as Error).message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) void main();
