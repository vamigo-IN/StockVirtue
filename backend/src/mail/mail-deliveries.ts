import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { EmailDeliveryStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { mailKindLabel } from './mail-kinds';
import {
  cleanError,
  EnqueueOptions,
  MailLane,
  MailMessage,
  MailReceiptStatus,
  MailSender,
  maskAddress,
  receiptStatus,
} from './mail.types';

/** A staff member as the sender of an email they asked for. */
export function staffSender(actor: {
  staffId: string;
  userId?: string;
}): MailSender {
  return { kind: 'staff', staffId: actor.staffId, userId: actor.userId };
}

/** The last email about something (an invitation, a request), for its page. */
export interface DeliveryStatusView {
  deliveryId: string;
  kind: string;
  label: string;
  status: MailReceiptStatus;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The row an email gets when it is asked for (MailDeliveries.begin). */
export interface DeliveryStart {
  id: string;
  /** The BullMQ job id it uses: the caller's own, or the row's id. */
  jobId: string;
  /** False when an earlier request with the same idempotency key made it. */
  fresh: boolean;
  status: EmailDeliveryStatus;
}

/** A QUEUED row this old whose job is gone or failed is settled by the sweep. */
export const STALE_QUEUED_MS = 30 * 60 * 1000;

const { QUEUED, SENT, FAILED, DROPPED, DIRECT_SENT } = EmailDeliveryStatus;

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * The delivery log (email_deliveries): one row per email from the moment it
 * is asked for, then what became of it. MailService writes the row when an
 * email is queued or sent directly; the mail processor records each try.
 *
 * Writing the log never stops an email: if the database can't take a row,
 * the email still goes (a warning is logged) and simply isn't tracked.
 * Neither does a failed status write: the sweep settles rows left QUEUED.
 * The privacy retention sweep deletes rows after 30 days (delivered) or 90
 * (failed): RETENTION.emailDeliveries / failedEmailDeliveries.
 */
@Injectable()
export class MailDeliveries {
  private readonly logger = new Logger(MailDeliveries.name);
  private lastWarn = 0;

  constructor(private readonly prisma: PrismaService) {}

  /** An email's idempotency key: its dedupe id, else its fixed job id. */
  static keyOf(opts: EnqueueOptions): string | null {
    return opts.dedupe?.id ?? opts.jobId ?? null;
  }

  /**
   * The row for an email about to be queued or sent. With an idempotency key
   * (a fixed job id or dedupe id) there is one row per key: a second request
   * gets the first one's row back (`fresh: false`) and must not send again
   * unless that row is still QUEUED. Null when the log is unavailable.
   */
  async begin(
    lane: MailLane,
    message: MailMessage,
    opts: EnqueueOptions,
  ): Promise<DeliveryStart | null> {
    const key = MailDeliveries.keyOf(opts);
    const id = randomUUID();
    const jobId = opts.jobId ?? id;
    const sender = opts.sender ?? { kind: 'system' as const };
    try {
      await this.prisma.emailDelivery.create({
        data: {
          id,
          lane,
          kind: opts.kind.slice(0, 40),
          recipient: message.to.trim().toLowerCase().slice(0, 320),
          // A code email's subject is kept off the log with its body; no
          // other subject carries a code or a link.
          subject: lane === 'priority' ? null : message.subject.slice(0, 200),
          jobId: opts.direct ? null : jobId,
          idempotencyKey: key,
          sensitive: lane === 'priority' || !!opts.sensitive,
          requestedBy: sender.kind,
          requestedByStaffId: sender.kind === 'staff' ? sender.staffId : null,
          requestedByUserId:
            sender.kind === 'staff'
              ? (sender.userId ?? null)
              : sender.kind === 'user'
                ? sender.userId
                : null,
          contextType: opts.context ? opts.context.type.slice(0, 40) : null,
          contextId: opts.context ? opts.context.id.slice(0, 64) : null,
        },
      });
      return { id, jobId, fresh: true, status: QUEUED };
    } catch (err) {
      if (key && isUniqueViolation(err)) {
        const row = await this.prisma.emailDelivery
          .findUnique({
            where: { idempotencyKey: key },
            select: { id: true, jobId: true, status: true },
          })
          .catch(() => null);
        if (row) {
          return {
            id: row.id,
            jobId: row.jobId ?? jobId,
            fresh: false,
            status: row.status,
          };
        }
      }
      this.warn(
        `mail.log unavailable kind=${opts.kind} lane=${lane} to=${maskAddress(message.to)}: ${cleanError(err)} (sent untracked)`,
      );
      return null;
    }
  }

  /** The SMTP server took it. */
  sent(id: string, attempts: number): Promise<void> {
    return this.write(id, {
      status: SENT,
      attempts,
      sentAt: new Date(),
      failedAt: null,
    });
  }

  /** A try failed and another is coming (the row stays QUEUED). */
  retrying(id: string, attempts: number, error: unknown): Promise<void> {
    return this.write(id, {
      status: QUEUED,
      attempts,
      lastError: cleanError(error),
    });
  }

  /**
   * Failed for good. A staff member who asked for it sees an alert in the
   * portal, unless the failure was `reported` to them already (the request
   * that asked for it got the error itself).
   */
  failed(
    id: string,
    attempts: number,
    error: unknown,
    opts: { reported?: boolean } = {},
  ): Promise<void> {
    const now = new Date();
    return this.write(id, {
      status: FAILED,
      attempts,
      lastError: cleanError(error),
      failedAt: now,
      alertDismissedAt: opts.reported ? now : null,
    });
  }

  /** A one-time code that expired while it waited: dropped, never sent. */
  dropped(id: string, attempts: number, reason: string): Promise<void> {
    return this.write(id, {
      status: DROPPED,
      attempts,
      lastError: cleanError(reason),
      failedAt: new Date(),
    });
  }

  /** Sent at once without the queue. */
  directSent(id: string): Promise<void> {
    return this.write(id, {
      status: DIRECT_SENT,
      attempts: 1,
      jobId: null,
      sentAt: new Date(),
    });
  }

  /** Back in the queue for another round of tries (an admin's Retry). */
  requeued(id: string): Promise<void> {
    return this.write(id, {
      status: QUEUED,
      attempts: 0,
      failedAt: null,
      alertDismissedAt: null,
    });
  }

  /**
   * Removes the row of an email that was never accepted: the caller got the
   * error and tries again itself (a daily job), so it mustn't look queued.
   */
  async discard(id: string): Promise<void> {
    try {
      await this.prisma.emailDelivery.deleteMany({
        where: { id, status: QUEUED },
      });
    } catch (err) {
      this.warn(`mail.log couldn't remove delivery ${id}: ${cleanError(err)}`);
    }
  }

  /**
   * The newest email about each of these things (`contextType` + ids),
   * optionally of these kinds only. Empty when the log is unavailable: the
   * pages that show it work without it.
   */
  async latestFor(
    contextType: string,
    ids: string[],
    kinds?: string[],
  ): Promise<Map<string, DeliveryStatusView>> {
    const out = new Map<string, DeliveryStatusView>();
    if (ids.length === 0) return out;
    try {
      const rows = await this.prisma.emailDelivery.findMany({
        where: {
          contextType,
          contextId: { in: ids },
          ...(kinds ? { kind: { in: kinds } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          kind: true,
          status: true,
          attempts: true,
          lastError: true,
          contextId: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      for (const r of rows) {
        if (!r.contextId || out.has(r.contextId)) continue;
        out.set(r.contextId, {
          deliveryId: r.id,
          kind: r.kind,
          label: mailKindLabel(r.kind),
          status: receiptStatus(r.status),
          attempts: r.attempts,
          lastError: r.lastError,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        });
      }
    } catch (err) {
      this.warn(`mail.log couldn't be read: ${cleanError(err)}`);
    }
    return out;
  }

  /** QUEUED rows on a lane asked for before `before`, oldest first. */
  async staleQueued(
    lane: MailLane,
    before: Date,
    take = 100,
  ): Promise<{ id: string; jobId: string | null; attempts: number }[]> {
    return this.prisma.emailDelivery.findMany({
      where: { lane, status: QUEUED, createdAt: { lt: before } },
      orderBy: { createdAt: 'asc' },
      take,
      select: { id: true, jobId: true, attempts: true },
    });
  }

  /**
   * Settles a row the sweep found stuck as QUEUED, only if nothing else has
   * moved it meanwhile. True when it changed.
   */
  async settle(
    id: string,
    outcome:
      | { status: 'SENT' }
      | { status: 'FAILED'; error: string; attempts?: number },
  ): Promise<boolean> {
    const now = new Date();
    const data: Prisma.EmailDeliveryUpdateManyMutationInput =
      outcome.status === 'SENT'
        ? { status: SENT, sentAt: now }
        : {
            status: FAILED,
            failedAt: now,
            lastError: cleanError(outcome.error),
            ...(outcome.attempts !== undefined
              ? { attempts: outcome.attempts }
              : {}),
          };
    try {
      const { count } = await this.prisma.emailDelivery.updateMany({
        where: { id, status: QUEUED },
        data,
      });
      return count > 0;
    } catch (err) {
      this.warn(`mail.log couldn't settle delivery ${id}: ${cleanError(err)}`);
      return false;
    }
  }

  private async write(
    id: string,
    data: Prisma.EmailDeliveryUpdateManyMutationInput,
  ): Promise<void> {
    try {
      await this.prisma.emailDelivery.updateMany({ where: { id }, data });
    } catch (err) {
      this.warn(`mail.log couldn't record delivery ${id}: ${cleanError(err)}`);
    }
  }

  /** At most one warning a minute: a down database fails every write. */
  private warn(line: string): void {
    const now = Date.now();
    if (now - this.lastWarn < 60_000) return;
    this.lastWarn = now;
    this.logger.warn(line);
  }
}
