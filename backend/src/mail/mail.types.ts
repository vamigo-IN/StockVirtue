import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { QUEUES } from '../queue/queue.module';

/**
 * Two lanes, so a one-time code never waits behind bulk mail:
 *  - `priority`: every email that carries a one-time code (BullMQ priority 1);
 *  - `bulk`: everything else (notifications, invitations, notices, digests).
 */
export type MailLane = 'priority' | 'bulk';

export const MAIL_LANES: readonly MailLane[] = ['priority', 'bulk'];

/** The BullMQ queue behind each lane. */
export const LANE_QUEUE: Record<MailLane, string> = {
  priority: QUEUES.mailPriority,
  bulk: QUEUES.mailBulk,
};

/** A finished email: rendered once, when it is queued. */
export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Who asked for an email. Shown on the Email delivery page; a staff member
 * hears about a failure in the portal (an alert with a Resend link).
 */
export type MailSender =
  | { kind: 'staff'; staffId: string; userId?: string }
  | { kind: 'user'; userId: string }
  /** Someone in the admin console (api…/admin). */
  | { kind: 'console' }
  | { kind: 'system' };

/**
 * What an email is about, e.g. `{ type: 'StaffInvitation', id }`: where its
 * Resend lives (a fresh code or link comes from the source, never a copy).
 */
export interface MailContext {
  type: string;
  id: string;
}

/** What a caller says about an email besides its content. */
export interface EnqueueOptions {
  /** Short label for logs and failed-job inspection, e.g. "signup-code". */
  kind: string;
  /** Who asked for it; the system when left out. */
  sender?: MailSender;
  /** What it is about (see MailContext). */
  context?: MailContext;
  /**
   * The code's lifetime: a job still waiting after this long is dropped
   * instead of sent (the code would no longer work).
   */
  expiresInSeconds?: number;
  /**
   * Holds a one-time code or a private link: its body is removed from Redis
   * if it fails for good. Always true on the priority lane.
   */
  sensitive?: boolean;
  /** Fixed job id, so the same email is never queued twice. */
  jobId?: string;
  /**
   * Keeps a second email with this id out for this long, even after the
   * first was sent and its job removed (re-runs of a daily job).
   */
  dedupe?: { id: string; ttlMs: number };
  /** Bulk lane only: higher numbers go after other bulk mail (digests). */
  priority?: number;
  /**
   * When Redis can't take the email, send it directly (default) or throw
   * (callers that retry on their own and must not send twice).
   */
  directFallback?: boolean;
  /**
   * Send now over the lane's SMTP pool instead of queuing, and throw if that
   * fails. For an email the caller must know was sent before it records
   * anything: the DPDP inactivity notice starts a 48-hour erasure clock, so a
   * notice that never left must not count (rule 8(2)).
   */
  direct?: boolean;
  /** Extra words for the dev console line (development without SMTP only). */
  devNote?: string;
}

/**
 * How an email left: queued, sent directly (Redis down) or logged (dev).
 * `deliveryId` is its row in the delivery log (absent when it isn't logged);
 * `duplicate` marks a second request with the same idempotency key, which
 * sent nothing (`status` is then the first one's).
 */
export type MailDispatch =
  | {
      via: 'queue';
      lane: MailLane;
      jobId: string;
      deliveryId?: string;
      duplicate?: true;
      status?: MailReceiptStatus;
    }
  | {
      via: 'direct';
      lane: MailLane;
      deliveryId?: string;
      duplicate?: true;
      status?: MailReceiptStatus;
    }
  | { via: 'console'; lane: MailLane };

/** Delivery as far as the queue can tell. */
export type MailOutcome = 'sent' | 'failed' | 'pending';

/** An email's state as the portal shows it ("Email queued", "Delivered"…). */
export type MailReceiptStatus = 'queued' | 'sent' | 'failed' | 'dropped';

/**
 * What an endpoint that sends an email answers about it at once: the portal
 * shows "Email queued", then polls the delivery for the outcome.
 */
export interface MailReceipt {
  /** The delivery log row; null when the email wasn't logged (dev console). */
  deliveryId: string | null;
  status: MailReceiptStatus;
}

/** The receipt for a dispatch (a duplicate reads its first request's state). */
export function receiptOf(dispatch: MailDispatch): MailReceipt {
  if (dispatch.via === 'console') return { deliveryId: null, status: 'sent' };
  return {
    deliveryId: dispatch.deliveryId ?? null,
    status: dispatch.status ?? (dispatch.via === 'queue' ? 'queued' : 'sent'),
  };
}

/** The portal's word for a delivery-log status. */
export function receiptStatus(
  status: 'QUEUED' | 'SENT' | 'FAILED' | 'DROPPED' | 'DIRECT_SENT',
): MailReceiptStatus {
  switch (status) {
    case 'QUEUED':
      return 'queued';
    case 'FAILED':
      return 'failed';
    case 'DROPPED':
      return 'dropped';
    default:
      return 'sent';
  }
}

/** A queued email as it sits in Redis. */
export interface MailJobData {
  v: 1;
  lane: MailLane;
  kind: string;
  to: string;
  subject: string;
  /** The HTML body, or `htmlZ` (raw deflate, base64) for long ones. */
  html?: string;
  htmlZ?: string;
  text: string;
  /** Epoch ms after which a code email is dropped instead of sent. */
  expiresAt?: number;
  sensitive?: boolean;
  /** Set once the body was removed (a failed code email). */
  redacted?: boolean;
  /** Its row in the delivery log (email_deliveries), when it has one. */
  deliveryId?: string;
}

/** HTML longer than this is stored compressed (summaries, long notices). */
const COMPRESS_OVER = 4 * 1024;

/** The job data for an email. */
export function toJobData(
  lane: MailLane,
  message: MailMessage,
  opts: EnqueueOptions,
  now = Date.now(),
): MailJobData {
  const data: MailJobData = {
    v: 1,
    lane,
    kind: opts.kind,
    to: message.to,
    subject: message.subject,
    text: message.text,
  };
  // Inline-styled HTML is long and repetitive: deflated it takes a tenth of
  // the room, which matters when thousands of summaries wait at 16:00.
  if (message.html.length > COMPRESS_OVER) {
    data.htmlZ = deflateRawSync(Buffer.from(message.html, 'utf8')).toString(
      'base64',
    );
  } else {
    data.html = message.html;
  }
  if (opts.expiresInSeconds && opts.expiresInSeconds > 0) {
    data.expiresAt = now + opts.expiresInSeconds * 1000;
  }
  if (lane === 'priority' || opts.sensitive) data.sensitive = true;
  return data;
}

/** The email a job holds. */
export function messageOf(data: MailJobData): MailMessage {
  const html = data.htmlZ
    ? inflateRawSync(Buffer.from(data.htmlZ, 'base64')).toString('utf8')
    : (data.html ?? '');
  return { to: data.to, subject: data.subject, html, text: data.text };
}

/** Placeholder left in a redacted job. */
export const REDACTED_TEXT =
  '[removed: this email held a one-time code or a private link]';

/**
 * The job data without its body: what a failed code email keeps in Redis
 * (who, which kind, the subject; never the code).
 */
export function redactJobData(data: MailJobData): MailJobData {
  const out: MailJobData = {
    ...data,
    text: REDACTED_TEXT,
    redacted: true,
  };
  delete out.html;
  delete out.htmlZ;
  return out;
}

/** "a•••@example.com", for logs. */
export function maskAddress(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '•••';
  return `${email[0]}•••${email.slice(at)}`;
}

/** Longest error kept in the delivery log. */
export const MAX_ERROR_LENGTH = 300;

/**
 * An error as the delivery log and the logs keep it: no addresses, links or
 * long numbers (a one-time code, a token), one line, at most 300 characters.
 * SMTP replies ("550 5.1.1 mailbox unavailable") stay readable.
 */
export function cleanError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Unknown error';
  const text = raw
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[^\s<>()"',;:]+@[^\s<>()"',;:]+/g, '[address]')
    .replace(/\b[a-z0-9_-]{24,}\b/gi, '[token]')
    .replace(/\d{4,}/g, '[number]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'Unknown error';
  return text.length > MAX_ERROR_LENGTH
    ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`
    : text;
}
