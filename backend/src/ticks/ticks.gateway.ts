import { Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Exchange, isExchange } from '../common/exchange';
import { AppConfig } from '../config/configuration';
import { unavailableIndex } from '../market/index-aliases';
import { ScripMasterService } from '../market/scrip-master.service';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeBusService } from './realtime-bus.service';
import { SmartApiWsService } from './smartapi-ws.service';
import { SubscribeDto } from './dto/subscribe.dto';
import { TickBusService } from './tick-bus.service';

interface ClientSubscription {
  exchange: Exchange;
  token: string;
  symbol: string;
}

interface JwtPayload {
  sub: string;
  type: 'access' | 'refresh';
}

/// Max distinct live tick subscriptions a single socket may hold.
const MAX_SUBS_PER_SOCKET = 300;

@WebSocketGateway({
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
})
export class TicksGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit
{
  private readonly logger = new Logger(TicksGateway.name);
  // socket.id -> set of "exchange:token" keys
  private readonly clientSubs = new Map<string, Set<string>>();
  // "exchange:token" -> symbol (for emitting friendly payloads)
  private readonly tokenIndex = new Map<string, ClientSubscription>();
  private readonly accessSecret: string;

  @WebSocketServer() server!: Server;

  constructor(
    private readonly upstream: SmartApiWsService,
    private readonly bus: TickBusService,
    private readonly realtime: RealtimeBusService,
    private readonly scripMaster: ScripMasterService,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    config: ConfigService<AppConfig, true>,
    private readonly gate: NoticeGateService,
  ) {
    this.accessSecret = config.get('jwt', { infer: true }).accessSecret;
  }

  onModuleInit() {
    // The app notice gate (W7 decision 2): when a material publish or the
    // switch changes who is blocked, drop the blocked accounts' sockets here.
    this.gate.onChange(() => void this.dropBlockedSockets());

    // Relay realtime notifications (from any fork, via Redis) to the target
    // user's sockets — or to everyone for an admin broadcast.
    this.realtime.onMessage((msg) => {
      if (msg.userId === null) {
        this.server.emit(msg.event, msg.payload);
      } else {
        this.server.to(`user:${msg.userId}`).emit(msg.event, msg.payload);
      }
    });

    this.bus.onTick((tick) => {
      const room = `${tick.exchange}:${tick.token}`;
      const entry = this.tokenIndex.get(room);
      // Volatile: a phone whose connection can't keep up skips this tick
      // instead of queueing it in server memory (a slow network's backlog
      // used to grow without bound). The next tick replaces it anyway.
      this.server.to(room).volatile.emit('tick', {
        symbol: entry?.symbol,
        exchange: tick.exchange,
        token: tick.token,
        ltp: tick.ltp,
        ts: tick.ts,
        open: tick.open,
        high: tick.high,
        low: tick.low,
        close: tick.close,
        volume: tick.volume,
        lastTradedQty: tick.lastTradedQty,
        bids: tick.bids,
        asks: tick.asks,
        // Left out at 0, the feed's "none" (an index has no circuit limits):
        // the app then keeps the numbers its screen opened with.
        upperCircuit: tick.upperCircuit || undefined,
        lowerCircuit: tick.lowerCircuit || undefined,
        yearHigh: tick.yearHigh || undefined,
        yearLow: tick.yearLow || undefined,
      });
    });
  }

  async handleConnection(client: Socket) {
    const token = this.extractToken(client);
    // Per-connection lines are debug: one each for every phone, every
    // reconnect, would bury the rest of the log (LOG_LEVEL=debug shows them).
    if (!token) {
      this.logger.debug(`reject ${client.id}: missing token`);
      client.disconnect(true);
      return;
    }
    try {
      const payload = await this.jwt.verifyAsync<JwtPayload>(token, {
        secret: this.accessSecret,
        algorithms: ['HS256'],
      });
      if (payload.type !== 'access') {
        throw new Error('wrong token type');
      }
      // Re-check the account: a blocked/deleted user must not keep (or open) a
      // live tick/notification stream on a still-valid access token.
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { status: true, noticeVersion: true, adultConfirmedAt: true },
      });
      if (!user || user.status === 'BLOCKED') {
        throw new Error('account not active');
      }
      // The app notice gate: refused like a blocked status, by a disconnect
      // here (never a connect_error, which the app answers by refreshing its
      // token and retrying). The client doesn't reconnect after it.
      if (this.gate.blocks(user)) {
        throw new Error('privacy notice not accepted');
      }
      client.data.userId = payload.sub;
      // Personal room so services can push notifications to this user's
      // sockets by id (see RealtimeBusService relay in onModuleInit).
      await client.join(`user:${payload.sub}`);
    } catch (err) {
      this.logger.debug(
        `reject ${client.id}: invalid token (${(err as Error).message})`,
      );
      client.disconnect(true);
      return;
    }
    this.clientSubs.set(client.id, new Set());
    this.logger.debug(
      `client connected ${client.id} (user ${client.data.userId})`,
    );
  }

  /**
   * Disconnects this process's sockets whose accounts the app notice gate
   * now blocks (W7 addendum §5.11.5), after one query for those accounts.
   */
  async dropBlockedSockets(): Promise<number> {
    if (!this.gate.on() || !this.server) return 0;
    const sockets = [...this.server.sockets.sockets.values()];
    const ids = [
      ...new Set(
        sockets
          .map((s) => s.data?.userId as string | undefined)
          .filter((id): id is string => !!id),
      ),
    ];
    if (!ids.length) return 0;
    try {
      const users = await this.prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, noticeVersion: true, adultConfirmedAt: true },
      });
      const blocked = new Set(
        users.filter((u) => this.gate.blocks(u)).map((u) => u.id),
      );
      let dropped = 0;
      for (const s of sockets) {
        if (blocked.has(s.data?.userId as string)) {
          s.disconnect(true);
          dropped++;
        }
      }
      if (dropped) {
        this.logger.log(
          `Disconnected ${dropped} socket(s) of accounts that must accept the privacy notice.`,
        );
      }
      return dropped;
    } catch (err) {
      this.logger.warn(
        `Couldn't check sockets against the notice gate: ${(err as Error).message}`,
      );
      return 0;
    }
  }

  async handleDisconnect(client: Socket) {
    const subs = this.clientSubs.get(client.id);
    if (!subs) return;
    for (const key of subs) {
      const entry = this.tokenIndex.get(key);
      if (entry) await this.upstream.removeRef(entry.exchange, entry.token);
    }
    this.clientSubs.delete(client.id);
    this.logger.debug(`client disconnected ${client.id}`);
  }

  @SubscribeMessage('subscribe')
  async handleSubscribe(
    @MessageBody() body: SubscribeDto,
    @ConnectedSocket() client: Socket,
  ) {
    const subs = this.clientSubs.get(client.id);
    if (!subs) return { ok: false, error: 'unknown client' };
    if (!this.scripMaster.isReady()) {
      return { ok: false, error: 'scrip master not ready' };
    }
    const accepted: ClientSubscription[] = [];
    const rejected: { symbol: string; reason: string }[] = [];
    for (const item of body.symbols) {
      const exchange = this.parseExchange(item.exchange ?? 'NSE');
      if (!exchange) {
        rejected.push({ symbol: item.symbol, reason: 'bad exchange' });
        continue;
      }
      const inst = this.scripMaster.getInstrument(item.symbol, exchange);
      if (!inst) {
        // An index the app lists that Angel has no row for says so.
        const reason =
          unavailableIndex(item.symbol, exchange)?.reason ?? 'not found';
        rejected.push({ symbol: item.symbol, reason });
        continue;
      }
      const key = `${inst.exchange}:${inst.token}`;
      if (subs.has(key)) continue;
      // Hard cap total live subscriptions per socket so one client can't
      // balloon the upstream Angel One subscription set.
      if (subs.size >= MAX_SUBS_PER_SOCKET) {
        rejected.push({ symbol: item.symbol, reason: 'subscription limit' });
        continue;
      }
      subs.add(key);
      this.tokenIndex.set(key, {
        exchange: inst.exchange,
        token: inst.token,
        symbol: inst.name,
      });
      await client.join(key);
      await this.upstream.addRef(inst.exchange, inst.token);
      accepted.push({
        exchange: inst.exchange,
        token: inst.token,
        symbol: inst.name,
      });
    }
    return { ok: true, accepted, rejected };
  }

  @SubscribeMessage('unsubscribe')
  async handleUnsubscribe(
    @MessageBody() body: SubscribeDto,
    @ConnectedSocket() client: Socket,
  ) {
    const subs = this.clientSubs.get(client.id);
    if (!subs) return { ok: false, error: 'unknown client' };
    const removed: string[] = [];
    for (const item of body.symbols) {
      const exchange = this.parseExchange(item.exchange ?? 'NSE');
      if (!exchange) continue;
      const inst = this.scripMaster.getInstrument(item.symbol, exchange);
      if (!inst) continue;
      const key = `${inst.exchange}:${inst.token}`;
      if (!subs.has(key)) continue;
      subs.delete(key);
      await client.leave(key);
      await this.upstream.removeRef(inst.exchange, inst.token);
      removed.push(key);
    }
    return { ok: true, removed };
  }

  @SubscribeMessage('status')
  status() {
    return {
      upstream: this.upstream.stats(),
      clients: this.clientSubs.size,
    };
  }

  private parseExchange(value: string): Exchange | null {
    const upper = value.toUpperCase();
    return isExchange(upper) ? upper : null;
  }

  private extractToken(client: Socket): string | undefined {
    // Only the Socket.IO auth payload or the Authorization header. The
    // query-string fallback was dropped: URLs leak into proxy/CDN/access logs,
    // so a short-lived access token must never ride there. The mobile client
    // already sends it via handshake.auth.token.
    const fromAuth = client.handshake.auth?.token as string | undefined;
    if (fromAuth) return fromAuth;
    const authHeader = client.handshake.headers['authorization'];
    if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7);
    return undefined;
  }
}
