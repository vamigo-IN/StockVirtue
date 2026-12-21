import { BadRequestException, Injectable } from '@nestjs/common';
import { OrderStatus, OrderType } from '@prisma/client';
import { addDays } from '../common/market-calendar';
import { paiseToRupees } from '../common/money';
import { HolidaysService } from '../market/holidays.service';
import { PnlService } from '../pnl/pnl.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  ClosedTrade,
  closedTrades,
  Held,
  isWeekId,
  ReportWeek,
  reportWeek,
  StopOrder,
  weekAt,
  WeekCard,
  weekCard,
  winRate,
} from './report-card.math';

/** A week's card and, when anything was traded in it, the week before's. */
export interface CardWithBefore {
  card: WeekCard;
  before: WeekCard | null;
}

/**
 * The weekly report card: how a week of trading went, worked out from the
 * orders whenever it is asked for (nothing is stored, so it always agrees
 * with the order history). The API shows it, and the worker sends it at the
 * weekend (report-card-send.service.ts).
 */
@Injectable()
export class ReportCardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pnl: PnlService,
    private readonly holidays: HolidaysService,
  ) {}

  /** A week's card and the week before's, from one read of the orders. */
  async cards(userId: string, week: ReportWeek): Promise<CardWithBefore> {
    const last = reportWeek(this.holidays.calendar(), addDays(week.id, -7));
    const { fills, adjustments } = await this.pnl.windowHistory(userId, {
      start: new Date(last.start),
      end: new Date(week.end),
    });
    const weeks = [week, last].map(({ start, end }) => ({
      fills,
      adjustments,
      start,
      end,
      trades: closedTrades(fills, adjustments, start, end),
    }));
    const stops = await this.stops(
      userId,
      weeks.flatMap((w) => w.trades),
    );
    const [card, before] = weeks.map((w) => weekCard({ ...w, stops }));
    return { card, before: before.orders > 0 ? before : null };
  }

  /** The orders that could have stopped a loss on these trades. */
  private async stops(
    userId: string,
    trades: readonly ClosedTrade[],
  ): Promise<StopOrder[]> {
    if (trades.length === 0) return [];
    return this.prisma.order.findMany({
      where: {
        userId,
        symboltoken: { in: [...new Set(trades.map((t) => t.symboltoken))] },
        OR: [
          {
            type: {
              in: [
                OrderType.STOP_LOSS,
                OrderType.STOP_LOSS_LIMIT,
                OrderType.TRAILING_STOP,
                OrderType.OCO,
              ],
            },
          },
          // A stop-limit becomes a limit order once its trigger is reached.
          { type: OrderType.LIMIT, triggerPriceP: { not: null } },
        ],
        status: { not: OrderStatus.REJECTED },
        shortIntent: false,
        createdAt: {
          gte: new Date(Math.min(...trades.map((t) => t.openedAt))),
          lte: new Date(Math.max(...trades.map((t) => t.closedAt))),
        },
      },
      select: {
        exchange: true,
        symboltoken: true,
        product: true,
        side: true,
        createdAt: true,
      },
    });
  }

  /**
   * GET /report-card: a week by its Saturday, or by default the last week
   * that is over (for someone whose first trade is this week, this one).
   */
  async view(userId: string, id?: string, now = Date.now()) {
    const cal = this.holidays.calendar();
    const current = weekAt(cal, now);
    if (id !== undefined && (!isWeekId(id) || id > current.id)) {
      throw new BadRequestException(
        'A week is asked for by its Saturday, like 2026-12-19.',
      );
    }
    const first = await this.prisma.order.findFirst({
      where: {
        userId,
        status: OrderStatus.FILLED,
        filledAt: { not: null },
      },
      orderBy: { filledAt: 'asc' },
      select: { filledAt: true },
    });
    const since = first?.filledAt?.getTime() ?? now;
    const week =
      id !== undefined
        ? reportWeek(cal, id)
        : since >= current.start
          ? current
          : reportWeek(cal, addDays(current.id, -7));
    const { card, before } = await this.cards(userId, week);
    return {
      week: week.id,
      from: week.from,
      to: week.to,
      /** Still running: the numbers are so far. */
      running: week.id === current.id,
      earlier: since < week.start ? addDays(week.id, -7) : null,
      later: week.id < current.id ? addDays(week.id, 7) : null,
      ...cardJson(card),
      before: before && {
        net: paiseToRupees(before.netP),
        trades: before.trades,
        won: before.won,
        winRate: winRate(before),
        withStop: before.withStop,
        held: heldJson(before.held),
      },
    };
  }
}

const heldJson = (held: Held | null) =>
  held && { trades: held.trades, seconds: Math.round(held.heldMs / 1000) };

const tradeJson = (t: ClosedTrade | null) =>
  t && {
    symbol: t.symbol,
    tradingsymbol: t.tradingsymbol,
    exchange: t.exchange,
    product: t.product,
    direction: t.direction,
    quantity: t.quantity,
    entryPrice: paiseToRupees(t.entryPriceP),
    exitPrice: paiseToRupees(t.exitPriceP),
    net: paiseToRupees(t.netP),
    heldSeconds: Math.round(t.heldMs / 1000),
    closedAt: new Date(t.closedAt).toISOString(),
  };

function cardJson(card: WeekCard) {
  return {
    orders: card.orders,
    net: paiseToRupees(card.netP),
    gross: paiseToRupees(card.grossP),
    charges: paiseToRupees(card.chargesP),
    dividends: paiseToRupees(card.dividendsP),
    trades: card.trades,
    won: card.won,
    winRate: winRate(card),
    best: tradeJson(card.best),
    worst: tradeJson(card.worst),
    held: heldJson(card.held),
    sameDay: heldJson(card.sameDay),
    longer: heldJson(card.longer),
    withStop: card.withStop,
  };
}
