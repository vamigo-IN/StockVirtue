import { Injectable, Logger } from '@nestjs/common';
import { DeviceToken, Notification, Order, Prisma } from '@prisma/client';
import { FirebaseAdminService } from '../firebase/firebase-admin.service';
import { sideHit } from '../orders/stop-loss-rules';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeBusService } from '../ticks/realtime-bus.service';

export interface NotificationPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

/** Everything needed to create an inbox notification. */
export interface CreateNotificationInput {
  kind?: string; // info | order | price | achievement | reminder | admin | trade-summary
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /**
   * False: the inbox and an open app only, no push to the phone (news that
   * is late, e.g. a summary for an earlier day). Default true.
   */
  push?: boolean;
}

export interface SerializedNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  data: unknown;
  read: boolean;
  createdAt: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly firebase: FirebaseAdminService,
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeBusService,
  ) {}

  // ─── Inbox: store + real-time + push ──────────────────────────────────

  private serialize(n: Notification): SerializedNotification {
    return {
      id: n.id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      data: n.data ?? null,
      read: n.readAt !== null,
      createdAt: n.createdAt.toISOString(),
    };
  }

  /** FCM data values must be strings. Flatten the payload for the pipe. */
  private toFcmData(
    kind: string,
    id: string,
    data?: Record<string, unknown>,
  ): Record<string, string> {
    const out: Record<string, string> = { kind, notificationId: id };
    if (data) {
      for (const [k, v] of Object.entries(data)) {
        if (v !== null && v !== undefined) out[k] = String(v);
      }
    }
    return out;
  }

  /**
   * The one place a user-facing notification is born: persist it to the inbox,
   * deliver it in real time to any open socket, and push it via FCM for
   * background delivery. Callers (order fills, alerts, achievements, reminders,
   * admin) go through here so everything lands in the fetchable inbox.
   */
  async create(
    userId: string,
    input: CreateNotificationInput,
  ): Promise<SerializedNotification> {
    ({ userId, input } = await this.recipient(userId, input));
    const row = await this.prisma.notification.create({
      data: this.rowData(userId, input),
    });
    return this.deliver(userId, row, input);
  }

  /**
   * Like create(), at most once per `key` (e.g. the daily trade summary's
   * "trade-summary:<userId>:<date>"): when a notification with this key
   * already exists, nothing is stored or sent and the result is null. The
   * database's unique key decides, so two runs can never both create it.
   */
  async createOnce(
    userId: string,
    key: string,
    input: CreateNotificationInput,
  ): Promise<SerializedNotification | null> {
    ({ userId, input } = await this.recipient(userId, input));
    let row: Notification;
    try {
      row = await this.prisma.notification.create({
        data: { ...this.rowData(userId, input), dedupeKey: key },
      });
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code === 'P2002') return null;
      throw err;
    }
    return this.deliver(userId, row, input);
  }

  /**
   * A hosted tournament’s trading account never signs in: what happens in
   * it (a fill, a square-off, a reminder) goes to the person it belongs to,
   * titled with the tournament’s name and carrying its id, so the app can
   * open that tournament’s account.
   */
  private async recipient(
    userId: string,
    input: CreateNotificationInput,
  ): Promise<{ userId: string; input: CreateNotificationInput }> {
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        accountOfId: true,
        tournamentAccount: {
          select: {
            tournamentId: true,
            tournament: { select: { name: true } },
          },
        },
      },
    });
    if (!account?.accountOfId) return { userId, input };
    const entry = account.tournamentAccount;
    return {
      userId: account.accountOfId,
      input: entry
        ? {
            ...input,
            title: `${entry.tournament.name} · ${input.title}`,
            data: { ...input.data, tournamentId: entry.tournamentId },
          }
        : input,
    };
  }

  private rowData(
    userId: string,
    input: CreateNotificationInput,
  ): Prisma.NotificationUncheckedCreateInput {
    return {
      userId,
      kind: input.kind ?? 'info',
      title: input.title,
      body: input.body,
      data: (input.data ?? undefined) as Prisma.InputJsonValue | undefined,
    };
  }

  /** A stored notification goes to the open app and (unless `push` is false) the phone. */
  private async deliver(
    userId: string,
    row: Notification,
    input: CreateNotificationInput,
  ): Promise<SerializedNotification> {
    const serialized = this.serialize(row);
    // Real-time (open app) — best-effort; never block on the bus.
    this.realtime
      .emitToUser(userId, 'notification', serialized)
      .catch((err: unknown) =>
        this.logger.warn(`realtime emit failed: ${(err as Error).message}`),
      );
    // Background push (closed app).
    if (input.push !== false) {
      await this.sendToUser(userId, {
        title: input.title,
        body: input.body,
        data: this.toFcmData(input.kind ?? 'info', row.id, input.data),
      });
    }
    return serialized;
  }

  /** The caller's notification inbox, newest first. */
  async list(userId: string, limit = 50): Promise<SerializedNotification[]> {
    const rows = await this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map((r) => this.serialize(r));
  }

  async unreadCount(userId: string): Promise<number> {
    return this.prisma.notification.count({
      where: { userId, readAt: null },
    });
  }

  async markRead(userId: string, id: string): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
  }

  async markAllRead(userId: string): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
  }

  /**
   * Deletes one of the caller's notifications (swiped away in the app); 0
   * when it isn't theirs or is already gone. Deleted rows never come back:
   * the app's list and badge are read from here.
   */
  async remove(userId: string, id: string): Promise<number> {
    const { count } = await this.prisma.notification.deleteMany({
      where: { id, userId },
    });
    return count;
  }

  /**
   * Deletes the caller's notifications ("Clear all" in the app): all of
   * them, or those created up to `before`.
   */
  async removeAll(userId: string, before?: Date): Promise<number> {
    const { count } = await this.prisma.notification.deleteMany({
      where: { userId, ...(before ? { createdAt: { lte: before } } : {}) },
    });
    return count;
  }

  /**
   * Admin broadcast: store a copy in every user's inbox, signal all open
   * sockets to refresh, and push via FCM. Returns the recipient count.
   */
  async broadcast(
    input: CreateNotificationInput,
  ): Promise<{ recipients: number }> {
    const kind = input.kind ?? 'admin';
    // Accounts in use only: never deleted or blocked ones, and never a
    // hosted tournament’s trading account (its person gets the copy).
    const users = await this.prisma.user.findMany({
      where: { status: 'ACTIVE', accountOfId: null },
      select: { id: true },
    });
    if (users.length > 0) {
      await this.prisma.notification.createMany({
        data: users.map((u) => ({
          userId: u.id,
          kind,
          title: input.title,
          body: input.body,
          data: (input.data ?? undefined) as Prisma.InputJsonValue | undefined,
        })),
      });
    }
    // One realtime event to everyone; clients show it and refetch their inbox.
    this.realtime
      .broadcast('notification', {
        id: null,
        kind,
        title: input.title,
        body: input.body,
        data: input.data ?? null,
        read: false,
        createdAt: new Date().toISOString(),
      })
      .catch(() => {});
    // FCM to every registered device of an account in use.
    const tokens = await this.prisma.deviceToken.findMany({
      where: { user: { status: 'ACTIVE' } },
    });
    await Promise.all(
      tokens.map((t) =>
        this.sendToToken(t, {
          title: input.title,
          body: input.body,
          data: { kind },
        }),
      ),
    );
    return { recipients: users.length };
  }

  async sendToUser(
    userId: string,
    payload: NotificationPayload,
  ): Promise<void> {
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId },
    });
    await Promise.all(tokens.map((t) => this.sendToToken(t, payload)));
  }

  async sendToToken(
    device: DeviceToken,
    payload: NotificationPayload,
  ): Promise<void> {
    if (!this.firebase.configured) {
      this.logger.log(
        `[DEV-FCM] → ${device.platform}/${device.token.slice(0, 8)}…: ${payload.title} • ${payload.body}`,
      );
      return;
    }
    try {
      await this.firebase.messaging().send({
        token: device.token,
        notification: { title: payload.title, body: payload.body },
        data: payload.data,
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token'
      ) {
        // App was uninstalled or token was rotated. Drop it.
        await this.prisma.deviceToken
          .delete({ where: { token: device.token } })
          .catch(() => {});
        return;
      }
      this.logger.warn(
        `FCM send failed for ${device.token.slice(0, 8)}…: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Hook called from OrdersService after a successful fill: the in-app
   * notification (inbox, open sockets, push). There is no email per fill any
   * more: people who turned the daily trade summary on (by email and/or in
   * the app) get one summary after the market closes instead
   * (trade-summary/, 16:00 IST on trading days).
   */
  async notifyOrderFilled(order: Order): Promise<void> {
    const price = order.fillPriceP
      ? `₹${(Number(order.fillPriceP) / 100).toFixed(2)}`
      : '?';
    // A stop-loss + target order says which of its two prices sold.
    const hit = sideHit(order);
    await this.create(order.userId, {
      kind: 'order',
      title: hit
        ? `${hit === 'target' ? 'Target' : 'Stop-loss'} hit — ${order.symbol}`
        : `${order.side} filled — ${order.symbol}`,
      body: hit
        ? `Sold ${order.quantity} @ ${price}. The ${hit === 'target' ? 'stop-loss' : 'target'} is cancelled.`
        : `${order.quantity} @ ${price} (${order.type})`,
      data: {
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
      },
    });
  }
}
