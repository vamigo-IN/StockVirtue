import { paiseToRupees } from '../common/money';
import { FillPnl, PnlReport, PnlTotals, PositionPnl } from './pnl.math';

/**
 * The P&L split as the API returns it, in rupees. The same five names on
 * every surface (portfolio summary, each position, analytics, the window
 * endpoint):
 *   realizedGross  realised P&L before charges
 *   charges        charges and taxes of the scope's fills, each once
 *   realizedNet    realizedGross − charges
 *   unrealized     open positions at the last price (gross)
 *   net            realizedNet + unrealized ("net P&L incl. open")
 */
export interface PnlJson {
  realizedGross: number;
  charges: number;
  realizedNet: number;
  unrealized: number;
  net: number;
}

export function pnlJson(t: PnlTotals): PnlJson {
  return {
    realizedGross: paiseToRupees(t.realizedGrossP),
    charges: paiseToRupees(t.chargesP),
    realizedNet: paiseToRupees(t.realizedNetP),
    unrealized: paiseToRupees(t.unrealizedP),
    net: paiseToRupees(t.netP),
  };
}

/** Realised only: for a scope whose open positions aren't priced. */
export function realizedPnlJson(
  t: PnlTotals,
): Pick<PnlJson, 'realizedGross' | 'charges' | 'realizedNet'> {
  return {
    realizedGross: paiseToRupees(t.realizedGrossP),
    charges: paiseToRupees(t.chargesP),
    realizedNet: paiseToRupees(t.realizedNetP),
  };
}

/** One fill's P&L (trade history): what it closed and its charges. */
export function fillPnlJson(f: FillPnl) {
  return {
    closedQuantity: f.closedQuantity,
    entryPrice: f.entryPriceP === null ? null : paiseToRupees(f.entryPriceP),
    realizedGross: paiseToRupees(f.realizedGrossP),
    charges: paiseToRupees(f.chargesP),
    realizedNet: paiseToRupees(f.realizedNetP),
  };
}

/** One position of a report, with its names. */
export function positionPnlJson(p: PositionPnl, priced: boolean) {
  return {
    symbol: p.symbol,
    tradingsymbol: p.tradingsymbol,
    symboltoken: p.symboltoken,
    exchange: p.exchange,
    product: p.product,
    quantity: p.quantity,
    avgPrice: paiseToRupees(p.avgPriceP),
    closedQuantity: p.closedQuantity,
    fills: p.fills,
    ...(priced ? pnlJson(p) : realizedPnlJson(p)),
  };
}

/** A whole report: totals, counts and the per-position breakdown. */
export function reportJson(r: PnlReport, priced: boolean) {
  return {
    from:
      r.window.start === null ? null : new Date(r.window.start).toISOString(),
    to: r.window.end === null ? null : new Date(r.window.end).toISOString(),
    ...(priced ? pnlJson(r) : realizedPnlJson(r)),
    fills: r.fills,
    realizedPositions: r.realizedPositions,
    winningPositions: r.winningPositions,
    positions: r.positions.map((p) => positionPnlJson(p, priced)),
  };
}
