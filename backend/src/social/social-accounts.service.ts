import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Prisma,
  SocialAccount,
  SocialAccountStatus,
  SocialNetwork,
  SocialPostStatus,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { SecretBoxService, SecretUnreadableError } from '../common/secret-box';
import { istDay } from '../newsroom/public/public-articles';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import { SocialClients } from './networks/clients';
import { SocialApiError } from './networks/http';
import {
  AccountSettings,
  defaultAccountSettings,
  NETWORK_RULES,
  readAccountSettings,
} from './social-config';
import { SocialSetupService } from './social-setup.service';
import { AccountSettingsDto } from './social.dto';

const S = SocialAccountStatus;

/** A connected account's tokens, sealed in social_accounts.credentials. */
export interface AccountCredentials {
  accessToken: string;
  refreshToken?: string | null;
  refreshExpiresAt?: string | null;
  /** When the access token was issued (Threads refreshes only day-old tokens). */
  issuedAt?: string;
}

/** What a connect hands over: the account on the network and its tokens. */
export interface ConnectedAccount {
  network: SocialNetwork;
  externalId: string;
  name: string;
  username: string | null;
  pictureUrl: string | null;
  profileUrl: string | null;
  credentials: AccountCredentials;
  tokenExpiresAt: Date | null;
}

export interface SocialAccountView {
  id: string;
  network: SocialNetwork;
  networkLabel: string;
  externalId: string;
  name: string;
  username: string | null;
  pictureUrl: string | null;
  profileUrl: string | null;
  status: SocialAccountStatus;
  problem: string | null;
  autoPost: boolean;
  autoPostSince: Date;
  settings: AccountSettings;
  limits: { maxHashtags: number; maxDailyLimit: number; needsPicture: boolean };
  tokenExpiresAt: Date | null;
  /** The sign-in renews itself (refresh token, or a token that doesn't expire). */
  renews: boolean;
  connectedAt: Date;
  connectedBy: string | null;
  lastPostedAt: Date | null;
  /** Automatic posts today (India time), against the daily limit. */
  postedToday: number;
}

/// Refresh X tokens this long before they run out (they last two hours).
const X_REFRESH_BEFORE_MS = 5 * 60_000;
/// Threads and LinkedIn tokens (60 days): refresh within this of the end.
const LONG_REFRESH_BEFORE_MS = 14 * 86_400_000;
/// A Threads token must be a day old before it can be refreshed.
const THREADS_MIN_AGE_MS = 86_400_000;
/// X refresh tokens are renewed now and then even when nothing is posted.
const X_KEEP_ALIVE_MS = 7 * 86_400_000;
/// One refresh at a time per account (X replaces its refresh token on use).
const LOCK_MS = 30_000;
const LOCK_WAIT_MS = 15_000;

/** The start of an India-time day, as an instant. */
export function istDayStart(at: Date): Date {
  return new Date(Date.parse(`${istDay(at)}T00:00:00+05:30`));
}

/**
 * The connected social accounts: their tokens (sealed, purpose
 * social-account), keeping those tokens fresh, and the portal's view.
 */
@Injectable()
export class SocialAccountsService {
  private readonly logger = new Logger(SocialAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly redis: RedisService,
    private readonly setup: SocialSetupService,
    private readonly clients: SocialClients,
    private readonly audit: AuditService,
  ) {}

  // ── Views ──────────────────────────────────────────────────────────────

  /** Every account that isn't disconnected, for the portal. */
  async list(now = new Date()): Promise<SocialAccountView[]> {
    const rows = await this.prisma.socialAccount.findMany({
      where: { status: { not: S.DISCONNECTED } },
      orderBy: [{ network: 'asc' }, { name: 'asc' }],
    });
    return this.views(rows, now);
  }

  async view(id: string, now = new Date()): Promise<SocialAccountView> {
    const row = await this.prisma.socialAccount.findUnique({ where: { id } });
    if (!row || row.status === S.DISCONNECTED) {
      throw new NotFoundException('That social account isn’t connected.');
    }
    return (await this.views([row], now))[0];
  }

  async views(rows: SocialAccount[], now = new Date()) {
    if (rows.length === 0) return [];
    const staffIds = [
      ...new Set(
        rows.map((r) => r.connectedById).filter((x): x is string => !!x),
      ),
    ];
    const [staff, today] = await Promise.all([
      staffIds.length
        ? this.prisma.staffProfile.findMany({
            where: { id: { in: staffIds } },
            select: { id: true, displayName: true },
          })
        : [],
      this.prisma.socialPost.groupBy({
        by: ['accountId'],
        where: {
          accountId: { in: rows.map((r) => r.id) },
          manual: false,
          status: { in: [SocialPostStatus.POSTED, SocialPostStatus.POSTING] },
          OR: [
            { postedAt: { gte: istDayStart(now) } },
            { status: SocialPostStatus.POSTING },
          ],
        },
        _count: { _all: true },
      }),
    ]);
    const names = new Map(staff.map((s) => [s.id, s.displayName]));
    const counts = new Map(today.map((t) => [t.accountId, t._count._all]));
    return rows.map((r): SocialAccountView => {
      const rules = NETWORK_RULES[r.network];
      return {
        id: r.id,
        network: r.network,
        networkLabel: rules.label,
        externalId: r.externalId,
        name: r.name,
        username: r.username,
        pictureUrl: r.pictureUrl,
        profileUrl: r.profileUrl,
        status: r.status,
        problem: r.problem,
        autoPost: r.autoPost,
        autoPostSince: r.autoPostSince,
        settings: readAccountSettings(r.network, r.settings),
        limits: {
          maxHashtags: rules.maxHashtags,
          maxDailyLimit: rules.maxDailyLimit,
          needsPicture: rules.needsPicture,
        },
        tokenExpiresAt: r.tokenExpiresAt,
        renews: this.renews(r),
        connectedAt: r.connectedAt,
        connectedBy: r.connectedById
          ? (names.get(r.connectedById) ?? null)
          : null,
        lastPostedAt: r.lastPostedAt,
        postedToday: counts.get(r.id) ?? 0,
      };
    });
  }

  /** Whether the sign-in keeps itself going (no reconnect every 60 days). */
  private renews(r: SocialAccount): boolean {
    if (!r.tokenExpiresAt) return true;
    if (r.network === SocialNetwork.X || r.network === SocialNetwork.THREADS) {
      return true;
    }
    try {
      return !!this.open(r).refreshToken;
    } catch {
      return false;
    }
  }

  // ── Credentials ────────────────────────────────────────────────────────

  open(row: Pick<SocialAccount, 'credentials'>): AccountCredentials {
    if (!row.credentials) {
      throw new SocialApiError('The account is disconnected.', 'auth');
    }
    try {
      const c = JSON.parse(
        this.secrets.open(row.credentials, 'social-account'),
      ) as AccountCredentials;
      if (!c.accessToken) throw new Error('no token');
      return c;
    } catch (err) {
      throw new SocialApiError(
        err instanceof SecretUnreadableError
          ? 'The account’s saved sign-in can’t be read (the encryption key changed). Connect it again.'
          : 'The account’s saved sign-in can’t be read. Connect it again.',
        'auth',
      );
    }
  }

  seal(c: AccountCredentials): string {
    return this.secrets.seal(JSON.stringify(c), 'social-account');
  }

  // ── Connecting ─────────────────────────────────────────────────────────

  /**
   * Saves a connected account: a new row, or the existing one for the same
   * account on the network (revived if it was disconnected). Automatic
   * posting starts from now, so no backlog goes out.
   */
  async connect(
    actor: StaffPrincipal,
    a: ConnectedAccount,
    client: ClientInfo,
    now = new Date(),
  ): Promise<SocialAccountView> {
    const credentials = this.seal({
      ...a.credentials,
      issuedAt: a.credentials.issuedAt ?? now.toISOString(),
    });
    const fields = {
      name: a.name.slice(0, 200),
      username: a.username?.slice(0, 200) ?? null,
      pictureUrl: a.pictureUrl?.slice(0, 2000) ?? null,
      profileUrl: a.profileUrl?.slice(0, 2000) ?? null,
      credentials,
      tokenExpiresAt: a.tokenExpiresAt,
      status: S.ACTIVE,
      problem: null,
      connectedById: actor.staffId,
      connectedAt: now,
      autoPostSince: now,
    };
    const row = await this.prisma.$transaction(async (tx) => {
      const before = await tx.socialAccount.findUnique({
        where: {
          network_externalId: { network: a.network, externalId: a.externalId },
        },
      });
      const saved = await tx.socialAccount.upsert({
        where: {
          network_externalId: { network: a.network, externalId: a.externalId },
        },
        create: {
          network: a.network,
          externalId: a.externalId,
          ...fields,
          autoPost: true,
          settings: defaultAccountSettings(
            a.network,
          ) as unknown as Prisma.InputJsonValue,
        },
        // A disconnected account comes back posting; a reconnected one keeps
        // its switch and settings.
        update: {
          ...fields,
          ...(before?.status === S.DISCONNECTED ? { autoPost: true } : {}),
        },
      });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action:
            before && before.status !== S.DISCONNECTED
              ? 'social.account.reconnect'
              : 'social.account.connect',
          entityType: 'SocialAccount',
          entityId: saved.id,
          after: {
            network: saved.network,
            name: saved.name,
            username: saved.username,
            externalId: saved.externalId,
          },
          ...client,
        },
        tx,
      );
      return saved;
    });
    return (await this.views([row], now))[0];
  }

  async update(
    actor: StaffPrincipal,
    id: string,
    dto: { autoPost?: boolean; settings?: AccountSettingsDto },
    client: ClientInfo,
    now = new Date(),
  ): Promise<SocialAccountView> {
    const row = await this.prisma.socialAccount.findUnique({ where: { id } });
    if (!row || row.status === S.DISCONNECTED) {
      throw new NotFoundException('That social account isn’t connected.');
    }
    const settings = dto.settings
      ? readAccountSettings(row.network, {
          ...readAccountSettings(row.network, row.settings),
          ...dto.settings,
        })
      : undefined;
    const switchedOn = dto.autoPost === true && !row.autoPost;
    const saved = await this.prisma.$transaction(async (tx) => {
      const next = await tx.socialAccount.update({
        where: { id },
        data: {
          ...(dto.autoPost !== undefined ? { autoPost: dto.autoPost } : {}),
          // Back on: from now, not the stories published while it was off.
          ...(switchedOn ? { autoPostSince: now } : {}),
          ...(settings
            ? { settings: settings as unknown as Prisma.InputJsonValue }
            : {}),
        },
      });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'social.account.update',
          entityType: 'SocialAccount',
          entityId: id,
          before: {
            autoPost: row.autoPost,
            settings: { ...readAccountSettings(row.network, row.settings) },
          },
          after: {
            autoPost: next.autoPost,
            settings: { ...readAccountSettings(next.network, next.settings) },
          },
          meta: { network: row.network, name: row.name },
          ...client,
        },
        tx,
      );
      return next;
    });
    return (await this.views([saved], now))[0];
  }

  /**
   * Deletes the account's tokens and stops posting to it. The row stays for
   * the post history; its posts still waiting are dropped.
   */
  async disconnect(
    actor: StaffPrincipal,
    id: string,
    client: ClientInfo,
  ): Promise<void> {
    const row = await this.prisma.socialAccount.findUnique({ where: { id } });
    if (!row || row.status === S.DISCONNECTED) {
      throw new NotFoundException('That social account isn’t connected.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.socialAccount.update({
        where: { id },
        data: {
          status: S.DISCONNECTED,
          credentials: '',
          tokenExpiresAt: null,
          autoPost: false,
          problem: null,
        },
      });
      await tx.socialPost.updateMany({
        where: { accountId: id, status: SocialPostStatus.QUEUED },
        data: {
          status: SocialPostStatus.SKIPPED,
          note: 'The account was disconnected.',
        },
      });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'social.account.disconnect',
          entityType: 'SocialAccount',
          entityId: id,
          before: { network: row.network, name: row.name },
          ...client,
        },
        tx,
      );
    });
  }

  /** The network refused the account's sign-in: it must be connected again. */
  async needsReconnect(id: string, problem: string): Promise<void> {
    await this.prisma.socialAccount.updateMany({
      where: { id, status: S.ACTIVE },
      data: { status: S.NEEDS_RECONNECT, problem: problem.slice(0, 500) },
    });
    this.logger.warn(`Social account ${id} needs connecting again: ${problem}`);
  }

  // ── Fresh tokens ───────────────────────────────────────────────────────

  /**
   * The account with a token that works now: refreshed first when it is
   * about to run out (one refresher at a time). Throws SocialApiError
   * ('auth') when the sign-in can't be renewed; the account is then marked
   * for reconnecting.
   */
  async usable(
    account: SocialAccount,
    now = new Date(),
  ): Promise<{ account: SocialAccount; credentials: AccountCredentials }> {
    let credentials = this.open(account);
    if (!this.dueForRefresh(account, credentials, now, false)) {
      this.assertNotExpired(account, now);
      return { account, credentials };
    }
    const key = `social:refresh:${account.id}`;
    const nonce = randomUUID();
    const got = await this.redis.client.set(key, nonce, 'PX', LOCK_MS, 'NX');
    if (got !== 'OK') {
      // Someone else is refreshing it: use what they save.
      const deadline = Date.now() + LOCK_WAIT_MS;
      while (Date.now() < deadline && (await this.redis.client.exists(key))) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const fresh = await this.prisma.socialAccount.findUniqueOrThrow({
        where: { id: account.id },
      });
      credentials = this.open(fresh);
      if (this.dueForRefresh(fresh, credentials, new Date(), true)) {
        throw new SocialApiError(
          'The account’s sign-in is being renewed. It will be tried again.',
          'temporary',
        );
      }
      return { account: fresh, credentials };
    }
    try {
      // Read again under the lock: it may have just been refreshed.
      const current = await this.prisma.socialAccount.findUniqueOrThrow({
        where: { id: account.id },
      });
      credentials = this.open(current);
      if (!this.dueForRefresh(current, credentials, now, false)) {
        return { account: current, credentials };
      }
      return await this.refresh(current, credentials, now);
    } finally {
      // Only our own lock.
      const held = await this.redis.client.get(key);
      if (held === nonce) await this.redis.client.del(key);
    }
  }

  /**
   * Whether to refresh now. `strict`: only when it can't wait (after another
   * process's refresh, a token that still works is good enough).
   */
  private dueForRefresh(
    a: SocialAccount,
    c: AccountCredentials,
    now: Date,
    strict: boolean,
  ): boolean {
    const left = a.tokenExpiresAt
      ? a.tokenExpiresAt.getTime() - now.getTime()
      : Infinity;
    switch (a.network) {
      case SocialNetwork.X:
        return !!c.refreshToken && left < X_REFRESH_BEFORE_MS;
      case SocialNetwork.THREADS: {
        if (strict) return left <= 0;
        const age = now.getTime() - Date.parse(c.issuedAt ?? '1970-01-01');
        return left < LONG_REFRESH_BEFORE_MS && age >= THREADS_MIN_AGE_MS;
      }
      case SocialNetwork.LINKEDIN:
        if (strict) return left <= 0;
        return !!c.refreshToken && left < LONG_REFRESH_BEFORE_MS;
      default:
        return false;
    }
  }

  private assertNotExpired(a: SocialAccount, now: Date) {
    if (a.tokenExpiresAt && a.tokenExpiresAt.getTime() <= now.getTime()) {
      throw new SocialApiError(
        `The ${NETWORK_RULES[a.network].label} sign-in ran out. Connect the account again.`,
        'auth',
      );
    }
  }

  private async refresh(
    a: SocialAccount,
    c: AccountCredentials,
    now: Date,
  ): Promise<{ account: SocialAccount; credentials: AccountCredentials }> {
    let next: AccountCredentials;
    let expiresAt: Date | null;
    try {
      switch (a.network) {
        case SocialNetwork.X: {
          const app = await this.app('x');
          const t = await this.clients.x.refresh(app, c.refreshToken!);
          next = {
            accessToken: t.accessToken,
            refreshToken: t.refreshToken ?? c.refreshToken,
            issuedAt: now.toISOString(),
          };
          expiresAt = t.expiresAt;
          break;
        }
        case SocialNetwork.THREADS: {
          const t = await this.clients.threads.refresh(c.accessToken);
          next = { accessToken: t.accessToken, issuedAt: now.toISOString() };
          expiresAt = t.expiresAt;
          break;
        }
        case SocialNetwork.LINKEDIN: {
          const app = await this.app('linkedin');
          const t = await this.clients.linkedin.refresh(app, c.refreshToken!);
          next = {
            accessToken: t.accessToken,
            refreshToken: t.refreshToken ?? c.refreshToken,
            refreshExpiresAt:
              t.refreshExpiresAt?.toISOString() ?? c.refreshExpiresAt ?? null,
            issuedAt: now.toISOString(),
          };
          expiresAt = t.expiresAt;
          break;
        }
        default:
          return { account: a, credentials: c };
      }
    } catch (err) {
      if (err instanceof SocialApiError && err.kind === 'auth') {
        await this.needsReconnect(a.id, err.message);
      }
      throw err;
    }
    const saved = await this.prisma.socialAccount.update({
      where: { id: a.id },
      data: { credentials: this.seal(next), tokenExpiresAt: expiresAt },
    });
    this.logger.log(
      `Renewed the ${NETWORK_RULES[a.network].label} sign-in of ${a.name}`,
    );
    return { account: saved, credentials: next };
  }

  /** The developer app, or an 'auth' error when it was removed or can't be read. */
  private async app<K extends 'x' | 'linkedin'>(key: K) {
    try {
      return await this.setup.app(key);
    } catch (err) {
      throw new SocialApiError((err as Error).message, 'auth');
    }
  }

  /**
   * The worker's twice-a-day pass: renew sign-ins before they run out even
   * when nothing is being posted, and mark the ones that ran out.
   */
  async keepAlive(
    now = new Date(),
  ): Promise<{ renewed: number; expired: number }> {
    const rows = await this.prisma.socialAccount.findMany({
      where: { status: S.ACTIVE, tokenExpiresAt: { not: null } },
    });
    let renewed = 0;
    let expired = 0;
    for (const a of rows) {
      try {
        const c = this.open(a);
        const old =
          a.network === SocialNetwork.X &&
          now.getTime() - Date.parse(c.issuedAt ?? '1970-01-01') >
            X_KEEP_ALIVE_MS;
        if (this.dueForRefresh(a, c, now, false) || old) {
          if (old) {
            // Make it due: X refreshes only tokens about to run out.
            await this.prisma.socialAccount.update({
              where: { id: a.id },
              data: { tokenExpiresAt: now },
            });
            a.tokenExpiresAt = now;
          }
          await this.usable(a, now);
          renewed++;
        } else if (a.tokenExpiresAt! <= now) {
          await this.needsReconnect(
            a.id,
            `The ${NETWORK_RULES[a.network].label} sign-in ran out. Connect the account again.`,
          );
          expired++;
        }
      } catch (err) {
        if (err instanceof SocialApiError && err.kind === 'auth') {
          await this.needsReconnect(a.id, err.message);
          expired++;
        } else {
          this.logger.warn(
            `Couldn’t renew the sign-in of social account ${a.id}: ${(err as Error).message}`,
          );
        }
      }
    }
    return { renewed, expired };
  }

  // ── Checking ───────────────────────────────────────────────────────────

  /** "Check": asks the network whether the account's sign-in still works. */
  async check(
    id: string,
    now = new Date(),
  ): Promise<{ ok: boolean; message: string; account: SocialAccountView }> {
    const row = await this.prisma.socialAccount.findUnique({ where: { id } });
    if (!row || row.status === S.DISCONNECTED) {
      throw new NotFoundException('That social account isn’t connected.');
    }
    try {
      const { account, credentials } = await this.usable(row, now);
      const token = credentials.accessToken;
      switch (account.network) {
        case SocialNetwork.X:
          await this.clients.x.me(token);
          break;
        case SocialNetwork.FACEBOOK:
          await this.clients.meta.checkPage(token, account.externalId);
          break;
        case SocialNetwork.INSTAGRAM:
          await this.clients.meta.checkInstagram(token, account.externalId);
          break;
        case SocialNetwork.LINKEDIN:
          await this.clients.linkedin.me(token);
          break;
        case SocialNetwork.THREADS:
          await this.clients.threads.me(token);
          break;
        case SocialNetwork.TELEGRAM:
          await this.clients.telegram.verify(token, account.externalId);
          break;
      }
      await this.prisma.socialAccount.update({
        where: { id },
        data: { status: S.ACTIVE, problem: null },
      });
      return {
        ok: true,
        message: `${NETWORK_RULES[row.network].label} accepted the sign-in.`,
        account: await this.view(id, now),
      };
    } catch (err) {
      if (!(err instanceof SocialApiError)) throw err;
      if (err.kind === 'auth') await this.needsReconnect(id, err.message);
      else if (err.kind === 'temporary') {
        throw new ServiceUnavailableException(err.message);
      }
      return {
        ok: false,
        message: err.message,
        account: await this.view(id, now),
      };
    }
  }
}
