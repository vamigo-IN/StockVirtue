import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { randomBytes } from 'node:crypto';
import { paiseToRupees } from '../common/money';
import { MailDeliveries } from '../mail/mail-deliveries';
import { MailReceiptStatus } from '../mail/mail.types';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queue.module';
import {
  EMPTY_ACCOUNT,
  isRemindable,
  type SignupStage,
  signupStage,
  STAGE_FILTERS,
  type StageFilter,
  stageSql,
} from '../users/signup-stage';
import {
  REMINDER_GAP_MS,
  SIGNUP_REMINDER_KIND,
  type SignupReminderJob,
  type SignupReminderResult,
} from './signup-reminders';
import { type UserFilter, userFilterSql } from './user-filters';

const PAGE_SIZE = 25;
/** Most accounts one click can name (a page shows 25). */
export const MAX_CHOSEN = 100;
/** Most accounts "delete all" removes in one go; press again for more. */
export const MAX_DELETE_ALL = 5000;
/** Reminder sends kept in the queue, for the page's "Recent sends". */
const SENDS_KEPT = 30;

/** One row of the Users page. */
export interface UserRow {
  id: string;
  displayName: string | null;
  phone: string | null;
  email: string | null;
  emailVerified: boolean;
  status: string;
  stage: SignupStage;
  /** How they sign in: "password", "google", "phone". */
  signIn: string[];
  isStaff: boolean;
  referralCode: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  /** When a deleted account's locked copy is erased. */
  eraseAfter: string | null;
  balance: number;
  orderCount: number;
  positionCount: number;
  referralCount: number;
  /** Nothing else is linked to it: the console may delete it. */
  deletable: boolean;
  reminders: {
    count: number;
    lastAt: string | null;
    lastStage: string | null;
    /** The last one's delivery, while the delivery log keeps it. */
    delivery: MailReceiptStatus | null;
  };
}

/** A reminder send as "Recent sends" shows it. */
export interface ReminderSend {
  id: string;
  stage: string;
  by: string;
  /** "everyone matching" or the number of people chosen. */
  scope: string;
  state: 'waiting' | 'sending' | 'done' | 'failed';
  at: string;
  result: SignupReminderResult | null;
  error: string | null;
}

/**
 * The admin console's Users page: accounts by sign-up stage
 * (users/signup-stage.ts), "finish signing up" reminders for the stages the
 * app can finish (sent by the worker, see signup-reminders.ts) and deleting
 * accounts that hold nothing at all.
 */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUES.signupReminders)
    private readonly queue: Queue<SignupReminderJob, SignupReminderResult>,
    /** The delivery log; without it the page shows no delivery state. */
    @Optional() private readonly deliveries?: MailDeliveries,
  ) {}

  async list(filter: UserFilter, pageAsked: number) {
    const where = userFilterSql(filter);
    const [totals, counts] = await Promise.all([
      this.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM users u WHERE ${where}`,
      this.counts(),
    ]);
    const total = totals[0]?.n ?? 0;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(1, pageAsked || 1), pages);
    const found = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT u.id FROM users u WHERE ${where}
      ORDER BY u."createdAt" DESC, u.id DESC
      LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`;
    const ids = found.map((r) => r.id);
    const [users, delivered] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: ids } },
        include: {
          wallet: { select: { balanceP: true } },
          staffProfile: { select: { id: true } },
          signupReminders: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { createdAt: true, stage: true },
          },
          _count: {
            select: {
              orders: true,
              positions: true,
              referrals: true,
              ownedRooms: true,
              roomMemberships: true,
              walletCredits: true,
              signupReminders: true,
            },
          },
        },
      }),
      this.deliveries
        ? this.deliveries.latestFor('User', ids, [SIGNUP_REMINDER_KIND])
        : Promise.resolve(new Map<string, { status: MailReceiptStatus }>()),
    ]);
    const byId = new Map(users.map((u) => [u.id, u]));
    const rows: UserRow[] = [];
    for (const id of ids) {
      const u = byId.get(id);
      if (!u) continue; // deleted between the two reads
      const stage = signupStage(u);
      const c = u._count;
      const signIn: string[] = [];
      if (u.passwordHash) signIn.push('password');
      if (u.firebaseUid) signIn.push(u.phone ? 'phone' : 'google');
      const last = u.signupReminders[0] ?? null;
      rows.push({
        id: u.id,
        displayName: u.displayName,
        phone: u.phone,
        email: u.emailAlias,
        emailVerified: u.emailVerified,
        status: u.status,
        stage,
        signIn,
        isStaff: !!u.staffProfile,
        referralCode: u.referralCode,
        createdAt: u.createdAt.toISOString(),
        lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        eraseAfter: u.eraseAfter?.toISOString() ?? null,
        balance: u.wallet ? paiseToRupees(u.wallet.balanceP) : 0,
        orderCount: c.orders,
        positionCount: c.positions,
        referralCount: c.referrals,
        // The same rule as EMPTY_ACCOUNT, which the delete checks again.
        deletable:
          stage === 'no-contact' &&
          !u.firebaseUid &&
          !u.lastLoginAt &&
          !u.staffProfile &&
          c.orders + c.positions + c.referrals === 0 &&
          c.ownedRooms + c.roomMemberships + c.walletCredits === 0,
        reminders: {
          count: c.signupReminders,
          lastAt: last?.createdAt.toISOString() ?? null,
          lastStage: last?.stage ?? null,
          delivery: delivered.get(u.id)?.status ?? null,
        },
      });
    }
    return {
      ...filter,
      page,
      pages,
      pageSize: PAGE_SIZE,
      total,
      counts,
      rows,
      sends: await this.recentSends(),
    };
  }

  /** How many accounts each filter matches (without the search). */
  async counts(): Promise<Record<StageFilter, number>> {
    const columns = STAGE_FILTERS.map(
      (f) =>
        Prisma.sql`(count(*) FILTER (WHERE ${stageSql(f)}))::int AS ${Prisma.raw(`"${f}"`)}`,
    );
    const [row] = await this.prisma.$queryRaw<Record<StageFilter, number>[]>`
      SELECT ${Prisma.join(columns, ', ')} FROM users u`;
    return row;
  }

  /**
   * Queues a reminder send for the chosen accounts, or for everyone the
   * filters match (`chosen` null). Says how many it can reach now and how
   * many the one-a-day rule leaves out; queues nothing if nobody is left.
   */
  async remind(filter: UserFilter, chosen: string[] | null, by: string) {
    if (!isRemindable(filter.stage)) {
      throw new BadRequestException(
        'Reminders are for accounts whose email isn’t confirmed or whose profile is unfinished.',
      );
    }
    const scope = chosen
      ? Prisma.sql`${stageSql(filter.stage)} AND u.id IN (${Prisma.join(chosen)})`
      : userFilterSql(filter);
    const since = new Date(Date.now() - REMINDER_GAP_MS);
    const recently = Prisma.sql`EXISTS (SELECT 1 FROM signup_reminders r WHERE r."userId" = u.id AND r."createdAt" > ${since})`;
    const [row] = await this.prisma.$queryRaw<
      { matched: number; reachable: number; recent: number }[]
    >`
      SELECT count(*)::int AS matched,
        (count(*) FILTER (WHERE u.status = 'ACTIVE' AND u."emailAlias" IS NOT NULL AND NOT ${recently}))::int AS reachable,
        (count(*) FILTER (WHERE ${recently}))::int AS recent
      FROM users u WHERE ${scope}`;
    if (!row || row.reachable === 0) {
      return {
        queued: null,
        matched: row?.matched ?? 0,
        reachable: 0,
        recent: row?.recent ?? 0,
      };
    }
    const id = `signup-${Date.now()}-${randomBytes(3).toString('hex')}`;
    await this.queue.add(
      'send',
      {
        stage: filter.stage,
        ...(chosen
          ? { ids: chosen }
          : { q: filter.q, reminded: filter.reminded }),
        by,
      },
      {
        jobId: id,
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: SENDS_KEPT,
        removeOnFail: SENDS_KEPT,
      },
    );
    return { queued: id, ...row };
  }

  /**
   * Deletes accounts that hold nothing: the chosen ones, or every empty one
   * the filters match (`chosen` null), at most MAX_DELETE_ALL. The delete
   * checks EMPTY_ACCOUNT itself, so an account that gained anything since
   * the page was shown stays. Returns the ids it deleted, for the audit log.
   */
  async deleteEmpty(filter: UserFilter, chosen: string[] | null) {
    if (filter.stage !== 'no-contact' && filter.stage !== 'empty') {
      throw new BadRequestException(
        'Only accounts with no email, phone or anything else can be deleted here.',
      );
    }
    const asked = chosen
      ? chosen
      : (
          await this.prisma.$queryRaw<{ id: string }[]>`
            SELECT u.id FROM users u
            WHERE ${userFilterSql({ ...filter, stage: 'empty' })}
            ORDER BY u."createdAt" ASC
            LIMIT ${MAX_DELETE_ALL}`
        ).map((r) => r.id);
    if (asked.length === 0) return { deleted: [] as string[], kept: 0 };
    const deleted = await this.prisma.$transaction(
      async (tx) => {
        const doomed = await tx.user.findMany({
          where: { id: { in: asked }, ...EMPTY_ACCOUNT },
          select: { id: true },
        });
        const ids = doomed.map((d) => d.id);
        if (ids.length === 0) return [];
        const res = await tx.user.deleteMany({
          where: { id: { in: ids }, ...EMPTY_ACCOUNT },
        });
        // Something changed under us: keep the trail exact by deleting none.
        if (res.count !== ids.length) {
          throw new BadRequestException(
            'Some of these accounts changed while deleting. Nothing was deleted; try again.',
          );
        }
        return ids;
      },
      // Thousands of accounts, each cascading through its own rows.
      { timeout: 60_000 },
    );
    return { deleted, kept: asked.length - deleted.length };
  }

  /** The last reminder sends, newest first (kept SENDS_KEPT each way). */
  async recentSends(): Promise<ReminderSend[]> {
    try {
      const jobs = await this.queue.getJobs(
        ['active', 'waiting', 'delayed', 'completed', 'failed'],
        0,
        SENDS_KEPT,
      );
      const views = await Promise.all(
        jobs.map(async (j): Promise<ReminderSend> => {
          const state = await j.getState();
          const progress =
            typeof j.progress === 'object' && j.progress
              ? (j.progress as unknown as SignupReminderResult)
              : null;
          return {
            id: j.id ?? '',
            stage: j.data.stage,
            by: j.data.by,
            scope: j.data.ids
              ? `${j.data.ids.length} chosen`
              : 'everyone matching',
            state:
              state === 'completed'
                ? 'done'
                : state === 'failed'
                  ? 'failed'
                  : state === 'active'
                    ? 'sending'
                    : 'waiting',
            at: new Date(j.timestamp).toISOString(),
            result: j.returnvalue ?? progress,
            error: state === 'failed' ? (j.failedReason ?? null) : null,
          };
        }),
      );
      return views.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10);
    } catch {
      // Redis unavailable: the page works without the panel.
      return [];
    }
  }
}
