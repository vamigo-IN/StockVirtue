import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailDelivery, EmailDeliveryStatus, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { SUPER_ADMIN } from '../rbac/rbac.catalog';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import { MailDeliveries } from './mail-deliveries';
import { MAIL_KIND_LABELS, mailKindLabel } from './mail-kinds';
import { MailQueue } from './mail-queue';
import { MailLane, receiptStatus } from './mail.types';

const { QUEUED, SENT, FAILED, DROPPED, DIRECT_SENT } = EmailDeliveryStatus;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;
export const DELIVERY_PAGE_SIZE = 50;
/** A failure alert stays in the portal this long unless dismissed. */
const ALERT_WINDOW_MS = 30 * DAY_MS;

export interface DeliveryFilters {
  status?: EmailDeliveryStatus;
  kind?: string;
  lane?: MailLane;
  /** IST calendar days, YYYY-MM-DD, both inclusive. */
  from?: string;
  to?: string;
  /** Part of the recipient's address. */
  q?: string;
  page?: number;
}

/** Where an email can be sent again, for "Resend from source". */
export interface DeliverySource {
  label: string;
  /** A portal page, or null when it lives elsewhere (the admin console). */
  href: string | null;
}

/** The start of an IST calendar day ("2026-12-01") as an instant. */
function istDayStart(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - IST_OFFSET_MS);
}

/** Where the email came from: the page whose action sends it again. */
export function deliverySource(
  r: Pick<EmailDelivery, 'contextType' | 'contextId' | 'requestedBy' | 'lane'>,
): DeliverySource | null {
  if (r.contextType === 'StaffInvitation') {
    return r.requestedBy === 'console'
      ? {
          label: 'Resend it from the admin console (Newsroom page)',
          href: null,
        }
      : {
          label: 'Resend it from Staff → Invitations',
          href: '/admin/staff?tab=invitations',
        };
  }
  if (r.contextType === 'PrivacyRequest' && r.contextId) {
    return {
      label: 'Open the privacy request',
      href: `/admin/privacy?request=${encodeURIComponent(r.contextId)}`,
    };
  }
  if (r.contextType === 'User') {
    // "Finish signing up" reminders (the only email about a User so far).
    return {
      label: 'Send another from the admin console (Users page)',
      href: null,
    };
  }
  if (r.contextType === 'ContactMessage') {
    return {
      label: 'Reply again from the admin console (Messages page)',
      href: null,
    };
  }
  if (r.lane === 'priority') {
    return { label: 'The person asks for a new code', href: null };
  }
  return null;
}

/**
 * Why an email can't be retried from the Email delivery page (null: it
 * can). Only a failed bulk email without a code or private link can: its
 * body is still in the queue (kept a week). Code emails and invitations lost
 * their body when they failed, so they go again from their source, with a
 * fresh code or link.
 */
export function retryBlocked(
  r: Pick<EmailDelivery, 'status' | 'lane' | 'sensitive' | 'jobId'>,
): string | null {
  if (r.status !== FAILED) return 'Only failed emails can be retried.';
  if (r.sensitive || r.lane !== 'bulk') {
    return "It held a one-time code or a private link, so its content wasn't kept. Send it again from where it started.";
  }
  if (!r.jobId) {
    return 'It was sent without the queue, so no copy was kept. Send it again from where it started.';
  }
  return null;
}

/**
 * The Email delivery page (mail.view / mail.manage) and what a staff member
 * sees of the emails they asked for: their status, and alerts for those
 * that couldn't be delivered.
 */
@Injectable()
export class MailAdminService {
  private readonly cfg: AppConfig['mail'];

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: MailQueue,
    private readonly deliveries: MailDeliveries,
    private readonly audit: AuditService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.cfg = config.get('mail', { infer: true });
  }

  /** Counts by status over the last 24 hours and 7 days. */
  async summary(now = new Date()) {
    const counts = async (since: Date) => {
      const groups = await this.prisma.emailDelivery.groupBy({
        by: ['status'],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
      });
      const by = (s: EmailDeliveryStatus) =>
        groups.find((g) => g.status === s)?._count._all ?? 0;
      return {
        queued: by(QUEUED),
        sent: by(SENT) + by(DIRECT_SENT),
        directSent: by(DIRECT_SENT),
        failed: by(FAILED),
        dropped: by(DROPPED),
        total: groups.reduce((n, g) => n + g._count._all, 0),
      };
    };
    const [last24h, last7d] = await Promise.all([
      counts(new Date(now.getTime() - DAY_MS)),
      counts(new Date(now.getTime() - 7 * DAY_MS)),
    ]);
    return {
      last24h,
      last7d,
      kinds: Object.entries(MAIL_KIND_LABELS).map(([key, label]) => ({
        key,
        label,
      })),
    };
  }

  /** The delivery log, newest first, filtered and paged. */
  async list(f: DeliveryFilters) {
    const page = Math.max(1, f.page ?? 1);
    const createdAt: Prisma.DateTimeFilter = {};
    if (f.from) createdAt.gte = istDayStart(f.from);
    if (f.to) createdAt.lt = new Date(istDayStart(f.to).getTime() + DAY_MS);
    const q = f.q?.trim().toLowerCase();
    const where: Prisma.EmailDeliveryWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.kind ? { kind: f.kind } : {}),
      ...(f.lane ? { lane: f.lane } : {}),
      ...(f.from || f.to ? { createdAt } : {}),
      ...(q ? { recipient: { contains: q } } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.emailDelivery.count({ where }),
      this.prisma.emailDelivery.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * DELIVERY_PAGE_SIZE,
        take: DELIVERY_PAGE_SIZE,
      }),
    ]);
    const names = await this.staffNames(rows);
    return {
      items: rows.map((r) => this.view(r, names)),
      page,
      pageSize: DELIVERY_PAGE_SIZE,
      total,
      totalPages: Math.max(1, Math.ceil(total / DELIVERY_PAGE_SIZE)),
    };
  }

  /**
   * One email's state, for whoever asked for it (or holds mail.view): what
   * the portal polls after "Email queued". Anyone else gets a 404.
   */
  async status(actor: StaffPrincipal, id: string) {
    const r = await this.prisma.emailDelivery.findUnique({ where: { id } });
    if (!r || !this.canSee(actor, r)) {
      throw new NotFoundException('No email with that id.');
    }
    return {
      deliveryId: r.id,
      kind: r.kind,
      label: mailKindLabel(r.kind),
      status: receiptStatus(r.status),
      attempts: r.attempts,
      maxAttempts: this.maxAttempts(r.lane),
      lastError: r.lastError,
      sentAt: r.sentAt,
      failedAt: r.failedAt,
      updatedAt: r.updatedAt,
      source: deliverySource(r),
    };
  }

  /**
   * Puts a failed email back in the queue for a fresh round of tries
   * (mail.manage). Only a failed bulk email without a code or private link,
   * whose stored copy hasn't expired; the others go again from their source.
   */
  async retry(actor: StaffPrincipal, id: string, client: ClientInfo) {
    const r = await this.prisma.emailDelivery.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('No email with that id.');
    const blocked = retryBlocked(r);
    if (blocked) throw new ConflictException(blocked);
    let result: Awaited<ReturnType<MailQueue['retryFailed']>>;
    try {
      result = await this.queue.retryFailed(r.lane as MailLane, r.jobId!);
    } catch {
      throw new ServiceUnavailableException(
        "The mail queue can't be reached right now. Try again in a minute.",
      );
    }
    if (result === 'missing') {
      throw new ConflictException(
        'Its stored copy has expired (failed emails are kept 7 days). Send it again from where it started.',
      );
    }
    if (result === 'redacted') {
      throw new ConflictException(
        "Its content wasn't kept. Send it again from where it started.",
      );
    }
    // 'retried', or 'not-failed': it is already back in the queue.
    await this.deliveries.requeued(id);
    await this.audit.recordSafely({
      actor: { userId: actor.userId, email: actor.email },
      action: 'mail.retry',
      entityType: 'EmailDelivery',
      entityId: id,
      after: { kind: r.kind, lane: r.lane },
      ...client,
    });
    const fresh = await this.prisma.emailDelivery.findUniqueOrThrow({
      where: { id },
    });
    return this.view(fresh, await this.staffNames([fresh]));
  }

  /**
   * The signed-in staff member's emails that couldn't be delivered and
   * that they haven't dismissed: the portal shows them as alerts, each with
   * where to send it again.
   */
  async alerts(actor: StaffPrincipal, now = new Date()) {
    const rows = await this.prisma.emailDelivery.findMany({
      where: {
        requestedByStaffId: actor.staffId,
        status: FAILED,
        alertDismissedAt: null,
        failedAt: { gte: new Date(now.getTime() - ALERT_WINDOW_MS) },
      },
      orderBy: { failedAt: 'desc' },
      take: 20,
    });
    return {
      items: rows.map((r) => ({
        deliveryId: r.id,
        kind: r.kind,
        label: mailKindLabel(r.kind),
        recipient: r.recipient,
        failedAt: r.failedAt,
        lastError: r.lastError,
        source: deliverySource(r),
      })),
    };
  }

  /** Hides one of the signed-in staff member's own failure alerts. */
  async dismiss(actor: StaffPrincipal, id: string) {
    const { count } = await this.prisma.emailDelivery.updateMany({
      where: { id, requestedByStaffId: actor.staffId, alertDismissedAt: null },
      data: { alertDismissedAt: new Date() },
    });
    return { ok: true, dismissed: count };
  }

  private canSee(
    actor: StaffPrincipal,
    r: Pick<EmailDelivery, 'requestedByStaffId'>,
  ): boolean {
    return (
      r.requestedByStaffId === actor.staffId ||
      actor.roles.includes(SUPER_ADMIN) ||
      actor.permissions.has('mail.view')
    );
  }

  private maxAttempts(lane: string): number {
    return lane === 'priority'
      ? this.cfg.priorityAttempts
      : this.cfg.bulkAttempts;
  }

  private async staffNames(
    rows: Pick<EmailDelivery, 'requestedByStaffId'>[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows.map((r) => r.requestedByStaffId).filter((x): x is string => !!x),
      ),
    ];
    if (ids.length === 0) return new Map();
    const staff = await this.prisma.staffProfile.findMany({
      where: { id: { in: ids } },
      select: { id: true, displayName: true },
    });
    return new Map(staff.map((s) => [s.id, s.displayName]));
  }

  private view(r: EmailDelivery, names: Map<string, string>) {
    const blocked = retryBlocked(r);
    return {
      id: r.id,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lane: r.lane,
      kind: r.kind,
      label: mailKindLabel(r.kind),
      recipient: r.recipient,
      subject: r.subject,
      status: r.status,
      attempts: r.attempts,
      maxAttempts: this.maxAttempts(r.lane),
      lastError: r.lastError,
      sentAt: r.sentAt,
      failedAt: r.failedAt,
      requestedBy: {
        type: r.requestedBy,
        name: r.requestedByStaffId
          ? (names.get(r.requestedByStaffId) ?? null)
          : null,
      },
      retryable: blocked === null,
      // Why not, for a failed email that can't be retried here.
      retryBlockedReason: r.status === FAILED ? blocked : null,
      source: deliverySource(r),
    };
  }
}
