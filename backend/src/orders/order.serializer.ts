import { Order } from '@prisma/client';
import { computeFees, feeSegmentFor } from '../common/fees';
import { futuresMarginP } from '../common/margin';
import { paiseToRupees } from '../common/money';
import { FillPnl } from '../pnl/pnl.math';
import { fillPnlJson } from '../pnl/pnl.serializer';

/// `pnl` is this fill's own P&L from the centralised calculation (see
/// PnlService.forOrders): what it closed, before charges, and its charges.
/// Absent for orders that didn't fill (or when it couldn't be worked out).
export function serializeOrder(o: Order, pnl?: FillPnl | null) {
  const fillPrice = o.fillPriceP !== null ? paiseToRupees(o.fillPriceP) : null;
  const limitPrice =
    o.limitPriceP !== null ? paiseToRupees(o.limitPriceP) : null;
  const triggerPrice =
    o.triggerPriceP !== null ? paiseToRupees(o.triggerPriceP) : null;
  const trailAmount =
    o.trailAmountP !== null ? paiseToRupees(o.trailAmountP) : null;
  const referenceP = o.fillPriceP ?? o.limitPriceP ?? o.triggerPriceP;
  const notional =
    referenceP !== null
      ? paiseToRupees(referenceP * BigInt(o.quantity))
      : null;

  // Recompute the breakdown from notional + side + segment so the API can
  // itemise the charges. It must add up to the charges actually taken
  // (`fees`): a fill without charges (expiry settlement at a fixed price)
  // itemises to zero, and one charged under an older schedule (F&O and MCX
  // before 18 Oct 2026) can't be itemised, so it gets null rather than lines
  // that disagree with `fees`.
  let feesBreakdown:
    | {
        brokerage: number;
        stt: number;
        exchange: number;
        sebi: number;
        stampDuty: number;
        gst: number;
        total: number;
      }
    | null = null;
  if (o.fillPriceP !== null) {
    const breakdown =
      o.feesP === 0n
        ? {
            brokerage: 0n,
            stt: 0n,
            exchange: 0n,
            sebi: 0n,
            stampDuty: 0n,
            gst: 0n,
            total: 0n,
          }
        : computeFees({
            side: o.side,
            exchange: o.exchange,
            notionalP: o.fillPriceP * BigInt(o.quantity),
            intraday: o.product === 'INTRADAY',
            segment: feeSegmentFor(o.exchange, o.tradingsymbol),
          });
    feesBreakdown =
      breakdown.total !== o.feesP
        ? null
        : {
            brokerage: paiseToRupees(breakdown.brokerage),
            stt: paiseToRupees(breakdown.stt),
            exchange: paiseToRupees(breakdown.exchange),
            sebi: paiseToRupees(breakdown.sebi),
            stampDuty: paiseToRupees(breakdown.stampDuty),
            gst: paiseToRupees(breakdown.gst),
            total: paiseToRupees(breakdown.total),
          };
  }

  return {
    id: o.id,
    symbol: o.symbol,
    tradingsymbol: o.tradingsymbol,
    symboltoken: o.symboltoken,
    exchange: o.exchange,
    side: o.side,
    type: o.type,
    product: o.product,
    origin: o.origin,
    quantity: o.quantity,
    // Futures on margin: the contract value (notional) isn't what left the
    // wallet — only the initial margin was blocked.
    leveraged: o.leveraged,
    margin:
      o.leveraged && referenceP !== null
        ? paiseToRupees(
            futuresMarginP(referenceP * BigInt(o.quantity), o.exchange, o.symbol),
          )
        : null,
    limitPrice,
    triggerPrice,
    trailAmount,
    fillPrice,
    notional,
    fees: paiseToRupees(o.feesP),
    feesBreakdown,
    pnl: pnl ? fillPnlJson(pnl) : null,
    status: o.status,
    rejectReason: o.rejectReason,
    createdAt: o.createdAt.toISOString(),
    filledAt: o.filledAt?.toISOString() ?? null,
  };
}
