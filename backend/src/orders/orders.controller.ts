import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Order, OrderStatus } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import {
  CurrentTradingAccount,
  TradingAccount,
  TradingAccountGuard,
  assertSegmentAllowed,
} from '../tournaments/trading-account';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Exchange, isExchange } from '../common/exchange';
import { paiseToRupees } from '../common/money';
import { FillPnl } from '../pnl/pnl.math';
import { PnlService } from '../pnl/pnl.service';
import { AutoSquareService } from './auto-square.service';
import { BasketOrderDto } from './dto/basket-order.dto';
import { ModifyOrderDto } from './dto/modify-order.dto';
import { PlaceOrderDto } from './dto/place-order.dto';
import { LimitWatcherService } from './limit-watcher.service';
import { serializeOrder } from './order.serializer';
import { OrdersService } from './orders.service';

const ORDER_STATUSES = Object.values(OrderStatus);

@Controller('orders')
@UseGuards(JwtAuthGuard, TradingAccountGuard)
export class OrdersController {
  private readonly logger = new Logger(OrdersController.name);

  constructor(
    private readonly orders: OrdersService,
    private readonly limitWatcher: LimitWatcherService,
    private readonly autoSquare: AutoSquareService,
    private readonly pnl: PnlService,
  ) {}

  /// Each filled order's own P&L (centralised): what it closed, before
  /// charges, and its charges. Best effort: trade history and order
  /// confirmations still answer, without `pnl`, if this fails.
  private async fillPnl(
    userId: string,
    orders: Order[],
  ): Promise<Map<string, FillPnl>> {
    if (!orders.some((o) => o.status === OrderStatus.FILLED)) {
      return new Map();
    }
    try {
      return await this.pnl.forOrders(userId, orders);
    } catch (err) {
      this.logger.warn(
        `Order P&L for ${userId} unavailable: ${(err as Error).message}`,
      );
      return new Map();
    }
  }

  private async serialize(userId: string, orders: Order[]) {
    const pnl = await this.fillPnl(userId, orders);
    return orders.map((o) => serializeOrder(o, pnl.get(o.id)));
  }

  @Post('auto-square')
  squareIntraday(@CurrentTradingAccount() account: TradingAccount) {
    return this.autoSquare.runForUser(account.userId);
  }

  // Each order does an outbound SmartAPI price fetch + a wallet-locking
  // transaction, so cap placement well above real active-trading rates.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post()
  async place(
    @CurrentTradingAccount() account: TradingAccount,
    @Body() dto: PlaceOrderDto,
  ) {
    const exchange = this.parseExchange(dto.exchange ?? 'NSE');
    assertSegmentAllowed(account, exchange);
    const order = await this.orders.place({
      userId: account.userId,
      symbol: dto.symbol,
      exchange,
      side: dto.side,
      quantity: dto.quantity,
      type: dto.type,
      product: dto.product,
      limitPrice: dto.limitPrice,
      triggerPrice: dto.triggerPrice,
      trailAmount: dto.trailAmount,
    });
    if (order.status === OrderStatus.PENDING) {
      this.limitWatcher.track(order);
    }
    // A market sell cancelled the pending sells that held its shares.
    const cancelled = order.cancelledOrders ?? [];
    for (const c of cancelled) this.limitWatcher.untrack(c.id);
    const [out] = await this.serialize(account.userId, [order]);
    return cancelled.length > 0
      ? { ...out, cancelledOrders: cancelled.map((c) => serializeOrder(c)) }
      : out;
  }

  /// Places every leg sequentially. We deliberately don't wrap the whole
  /// basket in a transaction — each leg's wallet / margin reservation needs
  /// the prior legs to be committed (a multi-leg short, for example, depends
  /// on the long leg's collateral being locked first). If one leg fails,
  /// earlier legs stay in their resulting state and the response surfaces
  /// per-leg success / error so the UI can show what cleared and what didn't.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('basket')
  async placeBasket(
    @CurrentTradingAccount() account: TradingAccount,
    @Body() dto: BasketOrderDto,
  ) {
    const results: Array<{
      ok: boolean;
      order?: ReturnType<typeof serializeOrder>;
      error?: string;
    }> = [];
    for (const leg of dto.legs) {
      try {
        const exchange = this.parseExchange(leg.exchange ?? 'NSE');
        assertSegmentAllowed(account, exchange);
        const order = await this.orders.place({
          userId: account.userId,
          symbol: leg.symbol,
          exchange,
          side: leg.side,
          quantity: leg.quantity,
          type: leg.type,
          product: leg.product,
          limitPrice: leg.limitPrice,
          triggerPrice: leg.triggerPrice,
          trailAmount: leg.trailAmount,
        });
        if (order.status === OrderStatus.PENDING) {
          this.limitWatcher.track(order);
        }
        for (const c of order.cancelledOrders ?? []) {
          this.limitWatcher.untrack(c.id);
        }
        const [out] = await this.serialize(account.userId, [order]);
        results.push({ ok: true, order: out });
      } catch (err) {
        results.push({
          ok: false,
          error: (err as Error).message ?? 'placement failed',
        });
      }
    }
    return {
      filled: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      legs: results,
    };
  }

  @Post(':id/cancel')
  async cancel(
    @CurrentTradingAccount() account: TradingAccount,
    @Param('id') id: string,
  ) {
    const order = await this.orders.cancel(account.userId, id);
    this.limitWatcher.untrack(id);
    return serializeOrder(order);
  }

  /// Edit a pending order's price and/or quantity in place. Returns the
  /// updated order; the limit-watcher is refreshed so the new threshold
  /// drives the next-tick decision.
  @Patch(':id')
  async modify(
    @CurrentTradingAccount() account: TradingAccount,
    @Param('id') id: string,
    @Body() body: ModifyOrderDto,
  ) {
    const order = await this.orders.modify(account.userId, id, body);
    // Pull the watcher off the old snapshot, then re-track with the
    // freshly-updated row so the new threshold takes effect.
    this.limitWatcher.untrack(id);
    if (order.status === OrderStatus.PENDING) {
      this.limitWatcher.track(order);
    }
    return serializeOrder(order);
  }

  @Get()
  async list(
    @CurrentTradingAccount() account: TradingAccount,
    @Query('limit') limitRaw = '50',
    @Query('status') statusRaw?: string,
    // The app's "Load more": the id of the last order it has.
    @Query('before') beforeRaw?: string,
  ) {
    const limit = Math.min(Math.max(parseInt(limitRaw, 10) || 50, 1), 200);
    const status = this.parseStatus(statusRaw);
    const before = beforeRaw?.trim().slice(0, 64) || undefined;
    const orders = await this.orders.list(account.userId, {
      status,
      limit,
      before,
    });
    return this.serialize(account.userId, orders);
  }

  @Get('export')
  async export(
    @CurrentTradingAccount() account: TradingAccount,
    @Res({ passthrough: false }) res: Response,
    @Query('format') formatRaw = 'csv',
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const format = formatRaw === 'json' ? 'json' : 'csv';
    const fromDate = parseDate(from);
    const toDate = parseDate(to);
    const orders = await this.orders.listForExport(
      account.userId,
      fromDate,
      toDate,
    );
    const pnl = await this.fillPnl(account.userId, orders);
    const today = new Date().toISOString().slice(0, 10);
    const filename = `stockvirtue-trades-${today}.${format}`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(
        JSON.stringify(
          orders.map((o) => serializeOrder(o, pnl.get(o.id))),
          null,
          2,
        ),
      );
      return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send(buildCsv(orders, pnl));
  }

  @Get(':id')
  async get(
    @CurrentTradingAccount() account: TradingAccount,
    @Param('id') id: string,
  ) {
    const [out] = await this.serialize(account.userId, [
      await this.orders.get(account.userId, id),
    ]);
    return out;
  }

  private parseExchange(value: string): Exchange {
    const upper = value.toUpperCase();
    if (!isExchange(upper)) {
      throw new BadRequestException(`Invalid exchange "${value}"`);
    }
    return upper;
  }

  private parseStatus(value: string | undefined): OrderStatus | undefined {
    if (!value) return undefined;
    const upper = value.toUpperCase() as OrderStatus;
    if (!ORDER_STATUSES.includes(upper)) {
      throw new BadRequestException(`Invalid status "${value}"`);
    }
    return upper;
  }
}

function parseDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : undefined;
}

const CSV_HEADERS = [
  'date',
  'time',
  'symbol',
  'tradingsymbol',
  'exchange',
  'side',
  'type',
  'product',
  'quantity',
  'price',
  'notional',
  'fees',
  'cashFlow',
  'status',
  'orderId',
  // Appended (positional readers keep working): this fill's realised P&L
  // before charges, and after its own charges (`fees`).
  'realizedGross',
  'realizedNet',
];

/// Cash this fill moved in the wallet balance. A futures BUY on margin only
/// paid its charges (the margin is blocked, not spent) and its closing SELL
/// settled just the P&L; everything else moved its full value.
function cashFlowOf(o: Order, pnl: FillPnl | undefined): number {
  const fillPrice = o.fillPriceP !== null ? paiseToRupees(o.fillPriceP) : 0;
  const notional = fillPrice * o.quantity;
  const fees = paiseToRupees(o.feesP);
  if (o.leveraged && o.side === 'BUY') return -fees;
  if (o.leveraged && pnl) return paiseToRupees(pnl.realizedNetP);
  return o.side === 'BUY' ? -(notional + fees) : notional - fees;
}

function buildCsv(orders: Order[], pnl: Map<string, FillPnl>): string {
  const lines: string[] = [CSV_HEADERS.join(',')];
  for (const o of orders) {
    const fillPrice = o.fillPriceP !== null ? paiseToRupees(o.fillPriceP) : 0;
    const notional = fillPrice * o.quantity;
    const fees = paiseToRupees(o.feesP);
    const fill = pnl.get(o.id);
    const cashFlow = cashFlowOf(o, fill);
    const filled = o.filledAt ?? o.createdAt;
    const row = [
      filled.toISOString().slice(0, 10),
      filled.toISOString().slice(11, 19),
      o.symbol,
      o.tradingsymbol,
      o.exchange,
      o.side,
      o.type,
      o.product,
      o.quantity,
      fillPrice.toFixed(2),
      notional.toFixed(2),
      fees.toFixed(2),
      cashFlow.toFixed(2),
      o.status,
      o.id,
      fill ? paiseToRupees(fill.realizedGrossP).toFixed(2) : '',
      fill ? paiseToRupees(fill.realizedNetP).toFixed(2) : '',
    ];
    lines.push(row.map(csvField).join(','));
  }
  return lines.join('\n');
}

function csvField(value: string | number): string {
  const s = String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}
