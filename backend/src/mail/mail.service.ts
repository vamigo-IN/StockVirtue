import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '../config/configuration';
import { sendingKind } from './mail-accounts';
import { MailDeliveries } from './mail-deliveries';
import { isConnectionError, MailQueue } from './mail-queue';
import { MailTransport } from './mail-transport';
import {
  cleanError,
  EnqueueOptions,
  MailContext,
  MailDispatch,
  MailLane,
  MailMessage,
  MailOutcome,
  MailReceipt,
  MailSender,
  maskAddress,
  receiptOf,
  receiptStatus,
  toJobData,
} from './mail.types';

/** What notify() takes besides the email itself. */
export interface NotifyOptions {
  /** For the delivery log, e.g. "privacy-answer"; "notice" by default. */
  kind?: string;
  sender?: MailSender;
  context?: MailContext;
}

/**
 * Transactional email with a shared, branded template layer. Used for:
 * one-time codes (sign-up, sign-in, password reset, staff and admin codes,
 * privacy requests), invitations, notices and the daily trade summary.
 *
 * Every email is rendered here and queued (mail-queue.ts): one-time codes on
 * the priority lane (BullMQ priority 1, worked by the API and the worker),
 * everything else on the rate-limited bulk lane (worker only). Callers keep
 * awaiting the same methods; they now return once the email is queued. If
 * Redis can't take it, the email is sent directly, as before the queue, so a
 * sign-in never breaks.
 *
 * Each email also gets a row in the delivery log (mail-deliveries.ts) when
 * it is asked for, which the mail workers keep up to date: the portal's
 * Email delivery page, the "Email queued" -> "Delivered" / "Couldn't
 * deliver" confirmations and the failure alerts read it. notify() and
 * sendStaffInvitation() return a receipt (delivery id + "queued").
 *
 * The layout is one open white column, not a card inside a card: the logo,
 * the message, a hairline, then a quiet footer with the app icon and links.
 * The logo and icon load from the website (`<site>/email/logo.png` and
 * `icon.png`, or MAIL_ASSETS_URL) instead of travelling as attachments, which
 * many mail apps list as a "stockvirtue.png" file on every message. With
 * images off the logo's alt text reads "StockVirtue". Templates are
 * table-based with inline CSS, the only layout email clients render
 * consistently.
 *
 * If SMTP_HOST/USER/PASS aren't configured the service runs in a dev fallback:
 * it logs a line (incl. the OTP, in dev only) to the console instead of
 * sending, so flows are testable without a mailbox. In production an unset
 * SMTP config makes every sender throw (503) rather than silently log secrets.
 */

/** Brand palette: the app's greens with slate text. */
const BRAND = {
  green: '#16A34A',
  greenDark: '#15803D',
  greenTint: '#F0FDF4',
  heading: '#0F172A',
  body: '#334155',
  muted: '#64748B',
  faint: '#94A3B8',
  line: '#E2E8F0',
  surface: '#F1F5F9',
  page: '#FFFFFF',
};

/** Who sends these emails, as on the website's footer. */
const COMPANY = 'Vamigo Media (OPC) Pvt. Ltd.';
const TAGLINE = 'Learn | Practice | Invest better';

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO =
  "'SF Mono',SFMono-Regular,Menlo,Consolas,'Liberation Mono','Courier New',monospace";

/** Keeps inbox previews to the preheader instead of the email's first lines. */
const PREHEADER_PAD = '&#8199;&#65279;&#847; '.repeat(60);

/** Accent tones for highlighted values (green = positive/buy, red = sell). */
type HeroTone = 'green' | 'red' | 'neutral';
const HERO_TONES: Record<HeroTone, { bar: string; value: string }> = {
  green: { bar: BRAND.green, value: BRAND.greenDark },
  red: { bar: '#DC2626', value: '#B91C1C' },
  neutral: { bar: '#CBD5E1', value: BRAND.heading },
};

/** Text colours for signed values in tables (+ green, − red). */
const VALUE_TONES: Record<HeroTone, string> = {
  green: BRAND.greenDark,
  red: '#B91C1C',
  neutral: BRAND.heading,
};

/** One row of listTable(): plain text, escaped when rendered. */
export interface ListRow {
  /** Bold main text, e.g. a symbol. */
  primary: string;
  /** Quiet line under it, e.g. "10:42 · NSE · Intraday · Market". */
  secondary?: string;
  /** Right-aligned value, e.g. "+₹1,240.00" or "Buy 10". */
  value: string;
  valueTone?: HeroTone;
  /** Quiet line under the value, e.g. a price. */
  valueNote?: string;
}

/** Longest pause between two looks at a queued email (waitForDelivery). */
const POLL_MAX_INTERVAL_MS = 2_000;

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly isProd: boolean;
  private readonly siteUrl: string;
  private readonly logoUrl: string;
  private readonly iconUrl: string;

  /**
   * True when some email account can send (the .env's or one added in the
   * admin console; see MailTransport).
   */
  get configured(): boolean {
    return this.transport.configured;
  }

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly transport: MailTransport,
    private readonly queue: MailQueue,
    /** The delivery log; without it (unit tests) nothing is tracked. */
    @Optional() private readonly deliveries?: MailDeliveries,
  ) {
    const smtp = config.get('smtp', { infer: true });
    this.isProd = config.get('nodeEnv', { infer: true }) === 'production';
    this.siteUrl = smtp.siteUrl;
    this.logoUrl = `${smtp.assetsUrl}/logo.png`;
    this.iconUrl = `${smtp.assetsUrl}/icon.png`;
    // The .env's accounts are known now; any added in the admin console are
    // read before the app starts (MailTransport logs them).
    if (!transport.configured) {
      this.logger.warn(
        'SMTP not configured in the .env (set SMTP_HOST/SMTP_USER/SMTP_PASS). Unless an email account is added in the admin console, emails will be logged to the console instead of sent.',
      );
    } else if (smtp.host) {
      this.logger.log(`SMTP configured (${smtp.host}:${smtp.port})`);
    }
  }

  // ── Public senders ───────────────────────────────────────────────
  // One-time codes go on the priority lane; everything else on bulk.

  /** Sign-up verification OTP. */
  async sendOtpEmail(
    to: string,
    code: string,
    ttlSeconds: number,
  ): Promise<void> {
    const minutes = this.minutes(ttlSeconds);
    await this.sendCode(
      {
        to,
        subject: 'Your StockVirtue verification code',
        html: this.codeEmail({
          heading: 'Verify your email',
          intro:
            'Welcome to StockVirtue! Enter this code in the app to finish setting up your account and start practising the markets.',
          code,
          minutes,
          preheader: `${code} is your StockVirtue verification code (expires in ${minutes} min).`,
        }),
        text: `Your StockVirtue verification code is ${code}. It expires in ${minutes} minute(s).`,
      },
      {
        kind: 'verify-code',
        expiresInSeconds: ttlSeconds,
        devNote: `code ${code}`,
      },
    );
  }

  /** Password-reset OTP. */
  async sendPasswordResetEmail(
    to: string,
    code: string,
    ttlSeconds: number,
  ): Promise<void> {
    const minutes = this.minutes(ttlSeconds);
    await this.sendCode(
      {
        to,
        subject: 'Reset your StockVirtue password',
        html: this.codeEmail({
          heading: 'Reset your password',
          intro:
            "Use this code in the app to set a new password. If you didn't request this, you can safely ignore this email — your password won't change.",
          code,
          minutes,
          preheader: `${code} is your StockVirtue password reset code (expires in ${minutes} min).`,
        }),
        text: `Your StockVirtue password reset code is ${code}. It expires in ${minutes} minute(s).`,
      },
      {
        kind: 'reset-code',
        expiresInSeconds: ttlSeconds,
        devNote: `reset code ${code}`,
      },
    );
  }

  /** Proves an email address before a privacy request is taken on the website. */
  async sendPrivacyCode(
    to: string,
    code: string,
    ttlSeconds: number,
  ): Promise<void> {
    const minutes = this.minutes(ttlSeconds);
    await this.sendCode(
      {
        to,
        subject: 'Your StockVirtue privacy request code',
        html: this.codeEmail({
          heading: 'Confirm your email',
          intro:
            "Enter this code on stockvirtue.com to send your privacy request. If you didn't ask for it, ignore this email: nothing happens without the code.",
          code,
          minutes,
          preheader: `${code} is your StockVirtue privacy request code (expires in ${minutes} min).`,
        }),
        text: `Your StockVirtue privacy request code is ${code}. It expires in ${minutes} minute(s). If you didn't ask for it, ignore this email.`,
      },
      {
        kind: 'privacy-code',
        expiresInSeconds: ttlSeconds,
        devNote: `privacy code ${code}`,
      },
    );
  }

  /** Second step of a newsroom portal sign-in. */
  async sendStaffLoginCode(
    to: string,
    code: string,
    ttlSeconds: number,
  ): Promise<void> {
    const minutes = this.minutes(ttlSeconds);
    await this.sendCode(
      {
        to,
        subject: 'Your StockVirtue newsroom sign-in code',
        html: this.codeEmail({
          heading: 'Newsroom sign-in',
          intro:
            "Enter this code to finish signing in to the StockVirtue newsroom. If you didn't just sign in, change your password now — someone else knows it.",
          code,
          minutes,
          preheader: `${code} is your StockVirtue newsroom sign-in code (expires in ${minutes} min).`,
        }),
        text: `Your StockVirtue newsroom sign-in code is ${code}. It expires in ${minutes} minute(s). If you didn't just sign in, change your password now.`,
      },
      {
        kind: 'staff-login-code',
        expiresInSeconds: ttlSeconds,
        devNote: `newsroom code ${code}`,
      },
    );
  }

  /** Code for choosing a new password on the newsroom portal. */
  async sendStaffPasswordReset(
    to: string,
    code: string,
    ttlSeconds: number,
  ): Promise<void> {
    const minutes = this.minutes(ttlSeconds);
    await this.sendCode(
      {
        to,
        subject: 'Reset your StockVirtue newsroom password',
        html: this.codeEmail({
          heading: 'Reset your password',
          intro:
            "Enter this code on the newsroom's password reset page to choose a new password. It's also your StockVirtue app password. If you didn't ask for this, ignore this email: your password stays as it is.",
          code,
          minutes,
          preheader: `${code} is your StockVirtue newsroom password reset code (expires in ${minutes} min).`,
        }),
        text: `Your StockVirtue newsroom password reset code is ${code}. It expires in ${minutes} minute(s). If you didn't ask for this, ignore this email.`,
      },
      {
        kind: 'staff-reset-code',
        expiresInSeconds: ttlSeconds,
        devNote: `newsroom reset code ${code}`,
      },
    );
  }

  /**
   * Invitation to join the newsroom with the given roles. Returns at once
   * with the email's receipt ("queued"); the delivery log follows it.
   */
  async sendStaffInvitation(
    to: string,
    opts: {
      inviterName: string;
      roleNames: string[];
      acceptUrl: string;
      expiresAt: Date;
      /** Who invited them (a failure alert goes back to a staff member). */
      sender?: MailSender;
      /** The invitation, where Resend lives. */
      invitationId?: string;
    },
  ): Promise<MailReceipt> {
    const roles = opts.roleNames.join(', ');
    const expires = opts.expiresAt.toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    });
    const heading = 'Join the StockVirtue newsroom';
    const bodyHtml = [
      this.para(
        `<b>${escapeHtml(opts.inviterName)}</b> invited you to the StockVirtue newsroom as <b>${escapeHtml(roles)}</b>.`,
      ),
      this.button('Accept the invitation', opts.acceptUrl),
      this.detailTable([
        { label: 'Role', value: roles },
        { label: 'Link expires', value: `${expires} IST` },
      ]),
      this.para(
        "If you already use StockVirtue, sign in with the same email and password. If you weren't expecting this, you can ignore this email: nothing happens until the invitation is accepted.",
      ),
    ].join('');
    const bodyText = `${opts.inviterName} invited you to the StockVirtue newsroom as ${roles}. Accept here: ${opts.acceptUrl} (expires ${expires} IST). If you weren't expecting this, ignore this email.`;
    // Same layout as notify(), but the link goes in the dev-console note so a
    // local setup without SMTP can still follow it. The link is a credential:
    // a failed job loses its body instead of keeping it in Redis, so only a
    // fresh invitation (Resend) can replace it.
    const dispatch = await this.enqueue(
      'bulk',
      this.compose({
        to,
        subject: `${opts.inviterName} invited you to the StockVirtue newsroom`,
        heading,
        bodyHtml,
        bodyText,
      }),
      {
        kind: 'staff-invite',
        sensitive: true,
        devNote: `invite ${opts.acceptUrl}`,
        sender: opts.sender,
        context: opts.invitationId
          ? { type: 'StaffInvitation', id: opts.invitationId }
          : undefined,
      },
    );
    return receiptOf(dispatch);
  }

  /**
   * Organizer portal codes: confirming the email on an application, and the
   * second step of every sign-in.
   */
  async sendOrganizerCode(
    to: string,
    code: string,
    ttlSeconds: number,
    purpose: 'apply' | 'login',
  ): Promise<void> {
    const minutes = this.minutes(ttlSeconds);
    const apply = purpose === 'apply';
    await this.sendCode(
      {
        to,
        subject: apply
          ? 'Confirm your email for StockVirtue tournaments'
          : 'Your StockVirtue organizer sign-in code',
        html: this.codeEmail({
          heading: apply ? 'Confirm your email' : 'Organizer sign-in',
          intro: apply
            ? 'Enter this code on the application form to confirm this email address. We’ll write to it about your application.'
            : "Enter this code to finish signing in to the StockVirtue organizer portal. If you didn't just sign in, reset your password now — someone else knows it.",
          code,
          minutes,
          preheader: `${code} is your StockVirtue ${apply ? 'confirmation' : 'organizer sign-in'} code (expires in ${minutes} min).`,
        }),
        text: apply
          ? `Your StockVirtue confirmation code is ${code}. It expires in ${minutes} minute(s).`
          : `Your StockVirtue organizer sign-in code is ${code}. It expires in ${minutes} minute(s). If you didn't just sign in, reset your password now.`,
      },
      {
        kind: apply ? 'organizer-apply-code' : 'organizer-login-code',
        expiresInSeconds: ttlSeconds,
        devNote: `organizer ${purpose} code ${code}`,
      },
    );
  }

  /**
   * The organizer portal's link to choose a password: after an approval (or
   * access restored without one), or to reset it. The link is a credential,
   * so a failed job drops its body, as a newsroom invitation's.
   */
  async sendOrganizerPasswordLink(
    to: string,
    opts: {
      orgName: string;
      url: string;
      expiresAt: Date;
      purpose: 'approved' | 'reset';
    },
  ): Promise<MailReceipt> {
    const expires = opts.expiresAt.toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    });
    const approved = opts.purpose === 'approved';
    const heading = approved
      ? 'You can host tournaments on StockVirtue'
      : 'Reset your organizer password';
    const bodyHtml = [
      this.para(
        approved
          ? `Good news: <b>${escapeHtml(opts.orgName)}</b> is approved to host trading tournaments on StockVirtue. Choose a password to sign in to the organizer portal.`
          : `Someone asked to reset the organizer portal password for <b>${escapeHtml(opts.orgName)}</b>. Choose a new password with the button below.`,
      ),
      this.button(
        approved ? 'Choose your password' : 'Choose a new password',
        opts.url,
      ),
      this.detailTable([
        { label: 'Sign-in email', value: to },
        { label: 'Link expires', value: `${expires} IST` },
      ]),
      this.para(
        approved
          ? 'Each time you sign in, we’ll also email you a one-time code. Once signed in, create a tournament, share its code, and follow the leaderboard live.'
          : "If you didn't ask for this, ignore this email: your password stays as it is.",
      ),
    ].join('');
    const bodyText = approved
      ? `${opts.orgName} is approved to host trading tournaments on StockVirtue. Choose your password here: ${opts.url} (the link expires ${expires} IST). Each sign-in also needs a code we email you.`
      : `Reset the organizer portal password for ${opts.orgName} here: ${opts.url} (the link expires ${expires} IST). If you didn't ask for this, ignore this email.`;
    const dispatch = await this.enqueue(
      'bulk',
      this.compose({
        to,
        subject: approved
          ? 'Approved: host tournaments on StockVirtue'
          : 'Reset your StockVirtue organizer password',
        heading,
        bodyHtml,
        bodyText,
      }),
      {
        kind: 'organizer-access',
        sensitive: true,
        devNote: `organizer link ${opts.url}`,
      },
    );
    return receiptOf(dispatch);
  }

  /**
   * Generic notification (no code), sent on the bulk lane. Used by referral,
   * achievement, privacy, newsroom and admin emails. `bodyHtml` is trusted
   * HTML the caller built from escaped values; pass plain text in `bodyText`
   * for non-HTML clients. `opts` names it in the delivery log (kind, who
   * asked, what about); the receipt says it is queued.
   */
  async notify(
    to: string,
    subject: string,
    heading: string,
    bodyHtml: string,
    bodyText: string,
    opts: NotifyOptions = {},
  ): Promise<MailReceipt> {
    const dispatch = await this.enqueue(
      'bulk',
      this.compose({ to, subject, heading, bodyHtml, bodyText }),
      {
        kind: opts.kind ?? 'notice',
        sender: opts.sender,
        context: opts.context,
      },
    );
    return receiptOf(dispatch);
  }

  /**
   * A finished email in the branded layout: what notify() sends. For callers
   * that pick the lane themselves (enqueue()), e.g. the admin sign-in code
   * and the daily trade summary.
   */
  compose(opts: {
    to: string;
    subject: string;
    heading: string;
    bodyHtml: string;
    bodyText: string;
    /** Inbox preview; the start of bodyText by default. */
    preheader?: string;
  }): MailMessage {
    return {
      to: opts.to,
      subject: opts.subject,
      html: this.layout(
        this.body(opts.heading, opts.bodyHtml),
        opts.preheader ?? opts.bodyText.slice(0, 140),
        opts.heading,
      ),
      text: this.withFooter(opts.bodyText),
    };
  }

  /**
   * Queues a finished email on a lane: the one way every email leaves. Codes
   * go on `priority` (BullMQ priority 1), everything else on `bulk`.
   *
   * - SMTP not configured: production throws 503 (as before the queue), so a
   *   sign-in answers "Email service is not configured"; development logs one
   *   console line instead.
   * - Redis can't take the job (down, or slower than MAIL_ENQUEUE_TIMEOUT_MS):
   *   the email is sent directly, as before the queue, unless the caller asks
   *   to get the error instead (`directFallback: false`).
   *
   * The email gets its delivery-log row first. With an idempotency key (a
   * fixed job id or dedupe id) a second request finds the first one's row
   * and sends nothing, unless that email is still waiting in the queue (then
   * it is queued again under the same job id, which BullMQ ignores while the
   * first job is there).
   */
  async enqueue(
    lane: MailLane,
    message: MailMessage,
    opts: EnqueueOptions,
  ): Promise<MailDispatch> {
    if (!this.configured) {
      if (this.isProd) {
        throw new ServiceUnavailableException(
          'Email service is not configured',
        );
      }
      this.logger.warn(
        `[DEV-EMAIL] to ${message.to} — ${message.subject}${opts.devNote ? ` (${opts.devNote})` : ''}`,
      );
      return { via: 'console', lane };
    }
    const track = this.deliveries
      ? await this.deliveries.begin(lane, message, opts)
      : null;
    const deliveryId = track?.id;
    const tracked = deliveryId ? { deliveryId } : {};
    if (track && !track.fresh && track.status !== 'QUEUED') {
      // The same logical email already went, or failed for good: never twice.
      this.logger.log(
        `mail outcome=duplicate kind=${opts.kind} lane=${lane} deliveryId=${track.id} status=${track.status} to=${maskAddress(message.to)}`,
      );
      const status = receiptStatus(track.status);
      return track.status === 'DIRECT_SENT'
        ? { via: 'direct', lane, ...tracked, duplicate: true, status }
        : {
            via: 'queue',
            lane,
            jobId: track.jobId,
            ...tracked,
            duplicate: true,
            status,
          };
    }
    if (opts.direct) {
      // The caller records the send (e.g. the DPDP inactivity notice), so it
      // must not count until the SMTP server has taken it: no queue, and
      // errors reach the caller.
      await this.sendDirect(lane, message, opts, deliveryId);
      return { via: 'direct', lane, ...tracked };
    }
    const fallback = opts.directFallback !== false;
    try {
      const data = toJobData(lane, message, opts);
      if (deliveryId) data.deliveryId = deliveryId;
      const jobId = await this.queue.add(
        lane,
        data,
        this.queue.jobOptions(
          lane,
          track ? { ...opts, jobId: track.jobId } : opts,
        ),
        fallback,
      );
      this.logger.debug(
        `mail outcome=queued kind=${opts.kind} lane=${lane} deliveryId=${deliveryId ?? '-'} jobId=${jobId} to=${maskAddress(message.to)}`,
      );
      return { via: 'queue', lane, jobId, ...tracked };
    } catch (err) {
      if (!fallback) {
        // The caller retries on its own: the email was never accepted.
        if (track?.fresh) await this.deliveries?.discard(track.id);
        throw err;
      }
      const reason = cleanError(err);
      if (isConnectionError(err)) {
        this.logger.warn(
          `Mail queue unavailable (${reason}); sending a ${opts.kind} email directly`,
        );
      } else {
        this.logger.error(
          `Couldn't queue a ${opts.kind} email (${reason}); sending it directly`,
        );
      }
      await this.sendDirect(lane, message, opts, deliveryId);
      return { via: 'direct', lane, ...tracked };
    }
  }

  /**
   * Sends without the queue and records it. A failure is thrown to the
   * caller, which reports it (so no portal alert is raised for it as well).
   */
  private async sendDirect(
    lane: MailLane,
    message: MailMessage,
    opts: EnqueueOptions,
    deliveryId: string | undefined,
  ): Promise<void> {
    const what = `kind=${opts.kind} lane=${lane} deliveryId=${deliveryId ?? '-'} to=${maskAddress(message.to)}`;
    try {
      await sendingKind(opts.kind, () => this.transport.deliver(lane, message));
    } catch (err) {
      this.logger.error(
        `mail outcome=failed ${what} attempts=1 direct=true error="${cleanError(err)}"`,
      );
      if (deliveryId) {
        await this.deliveries?.failed(deliveryId, 1, err, { reported: true });
      }
      throw err;
    }
    this.logger.log(`mail outcome=sent ${what} attempts=1 direct=true`);
    if (deliveryId) await this.deliveries?.directSent(deliveryId);
  }

  /**
   * Watches a queued email until it is sent or has failed for good, up to
   * `timeoutMs`. A job that is gone was sent: sent mail is removed from Redis
   * at once, while failures are kept an hour. Emails sent directly or logged
   * (dev) count as sent.
   */
  async waitForDelivery(
    dispatch: MailDispatch,
    timeoutMs: number,
  ): Promise<MailOutcome> {
    if (dispatch.via !== 'queue') return 'sent';
    const deadline = Date.now() + timeoutMs;
    let pause = 250;
    for (;;) {
      const state = await this.queue
        .state(dispatch.lane, dispatch.jobId)
        .catch(() => 'error');
      if (state === 'failed') return 'failed';
      if (state === 'completed' || state === 'unknown') return 'sent';
      if (Date.now() + pause > deadline) return 'pending';
      await new Promise((resolve) => setTimeout(resolve, pause));
      pause = Math.min(pause * 2, POLL_MAX_INTERVAL_MS);
    }
  }

  // ── Reusable body components (compose into notify() bodyHtml) ─────
  // Each returns trusted HTML; plain-text inputs are HTML-escaped here so
  // callers pass raw strings. `para()` takes trusted HTML for inline emphasis.

  /** A highlighted value (wallet credit, trade fill…) with an accent bar. */
  heroCard(opts: {
    eyebrow: string;
    value: string;
    caption?: string;
    tone?: HeroTone;
  }): string {
    const t = HERO_TONES[opts.tone ?? 'green'];
    const caption = opts.caption
      ? `<div style="font-family:${FONT};font-size:14px;line-height:20px;color:${BRAND.muted};margin-top:4px;">${escapeHtml(opts.caption)}</div>`
      : '';
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px;"><tr>
      <td style="border-left:3px solid ${t.bar};padding:4px 0 4px 18px;">
        <div style="font-family:${FONT};font-size:12px;line-height:16px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${BRAND.muted};">${escapeHtml(opts.eyebrow)}</div>
        <div style="font-family:${FONT};font-size:30px;line-height:38px;font-weight:800;letter-spacing:-0.5px;color:${t.value};margin-top:6px;">${escapeHtml(opts.value)}</div>
        ${caption}
      </td></tr></table>`;
  }

  /** Key→value rows divided by hairlines (e.g. order type / product). */
  detailTable(rows: Array<{ label: string; value: string }>): string {
    const cells = rows
      .map(
        (r) => `<tr>
        <td valign="top" style="padding:12px 16px 12px 0;border-bottom:1px solid ${BRAND.line};font-family:${FONT};font-size:14px;line-height:20px;color:${BRAND.muted};white-space:nowrap;">${escapeHtml(r.label)}</td>
        <td align="right" valign="top" style="padding:12px 0;border-bottom:1px solid ${BRAND.line};font-family:${FONT};font-size:14px;line-height:20px;font-weight:600;color:${BRAND.heading};word-break:break-word;">${escapeHtml(r.value)}</td>
      </tr>`,
      )
      .join('');
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px;border-top:1px solid ${BRAND.line};">${cells}</table>`;
  }

  /** A badge glyph in a soft circle beside its title (achievements). */
  badgeTile(opts: { glyph: string; title: string; subtitle?: string }): string {
    const subtitle = opts.subtitle
      ? `<div style="font-family:${FONT};font-size:14px;line-height:21px;color:${BRAND.muted};margin-top:2px;">${escapeHtml(opts.subtitle)}</div>`
      : '';
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px;"><tr>
      <td width="60" height="60" align="center" valign="middle" bgcolor="${BRAND.greenTint}" style="width:60px;height:60px;border-radius:30px;background:${BRAND.greenTint};font-size:30px;line-height:60px;text-align:center;">${escapeHtml(opts.glyph)}</td>
      <td valign="middle" style="padding-left:16px;">
        <div style="font-family:${FONT};font-size:18px;line-height:24px;font-weight:700;color:${BRAND.heading};">${escapeHtml(opts.title)}</div>
        ${subtitle}
      </td></tr></table>`;
  }

  /** A call-to-action button that also renders in Outlook. */
  button(label: string, url: string): string {
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr>
      <td align="center" bgcolor="${BRAND.green}" style="border-radius:8px;background:${BRAND.green};">
        <a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:13px 24px;font-family:${FONT};font-size:15px;line-height:20px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">${escapeHtml(label)}</a>
      </td></tr></table>`;
  }

  /** Someone's own words (a message, a request), set apart from ours. */
  quote(text: string): string {
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px;"><tr>
      <td style="border-left:3px solid ${BRAND.line};padding:2px 0 2px 16px;font-family:${FONT};font-size:15px;line-height:24px;color:${BRAND.muted};">${escapeHtml(text).replace(/\r?\n/g, '<br>')}</td>
    </tr></table>`;
  }

  /** Standard body paragraph. `html` is trusted (allows <b>/<a> emphasis). */
  para(html: string): string {
    return `<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:26px;color:${BRAND.body};">${html}</p>`;
  }

  /** Smaller, quieter paragraph for small print (who to contact…). */
  note(html: string): string {
    return `<p style="margin:8px 0 16px;font-family:${FONT};font-size:14px;line-height:22px;color:${BRAND.muted};">${html}</p>`;
  }

  /** A small uppercase label over a section (e.g. "All trades"). */
  sectionTitle(text: string): string {
    return `<div style="margin:8px 0 8px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${BRAND.muted};">${escapeHtml(text)}</div>`;
  }

  /**
   * Rows divided by hairlines: the main text over a quiet line, and a
   * right-aligned value (toned green or red for gains and losses) over a
   * quiet note. Every value is escaped. Kept lean: a long day's summary has
   * ~85 rows, and Gmail clips an email past ~100 KB.
   */
  listTable(rows: ListRow[]): string {
    const quiet = `<div style="font-size:12px;line-height:18px;font-weight:400;color:${BRAND.muted};">`;
    const cell = `border-bottom:1px solid ${BRAND.line};font-family:${FONT};font-size:14px;line-height:20px;`;
    const cells = rows
      .map((r) => {
        const secondary = r.secondary
          ? `${quiet}${escapeHtml(r.secondary)}</div>`
          : '';
        const valueNote = r.valueNote
          ? `${quiet}${escapeHtml(r.valueNote)}</div>`
          : '';
        return `<tr><td valign="top" style="padding:10px 12px 10px 0;${cell}font-weight:600;color:${BRAND.heading};word-break:break-word;">${escapeHtml(r.primary)}${secondary}</td><td align="right" valign="top" style="padding:10px 0;${cell}font-weight:700;color:${VALUE_TONES[r.valueTone ?? 'neutral']};white-space:nowrap;">${escapeHtml(r.value)}${valueNote}</td></tr>`;
      })
      .join('');
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;border-top:1px solid ${BRAND.line};">${cells}</table>`;
  }

  // ── Internals ────────────────────────────────────────────────────

  private minutes(ttlSeconds: number): number {
    return Math.max(1, Math.round(ttlSeconds / 60));
  }

  /** The plain-text sign-off every email ends with. */
  private withFooter(text: string): string {
    return `${text}\n\n-- \nStockVirtue · ${TAGLINE}\n${this.siteUrl}\nThis is an automated email, so replies aren't read. To reach us: ${this.siteUrl}/contact`;
  }

  /** A one-time code email on the priority lane. */
  private async sendCode(
    message: MailMessage,
    opts: EnqueueOptions & { expiresInSeconds: number },
  ): Promise<void> {
    await this.enqueue(
      'priority',
      { ...message, text: this.withFooter(message.text) },
      { ...opts, sensitive: true },
    );
  }

  private headingHtml(heading: string): string {
    return `<h1 class="sv-h1" style="margin:0 0 16px;font-family:${FONT};font-size:24px;line-height:32px;font-weight:700;letter-spacing:-0.3px;color:${BRAND.heading};">${escapeHtml(heading)}</h1>`;
  }

  /** A heading over trusted body HTML. */
  private body(heading: string, bodyHtml: string): string {
    return `${this.headingHtml(heading)}
      <div style="font-family:${FONT};font-size:16px;line-height:26px;color:${BRAND.body};">${bodyHtml}</div>`;
  }

  /**
   * Full branded HTML document. `inner` is the body content (already-built,
   * trusted HTML); `preheader` is the hidden inbox preview snippet.
   */
  private layout(inner: string, preheader = '', title = 'StockVirtue'): string {
    const year = new Date().getFullYear();
    const site = escapeHtml(this.siteUrl);
    const link = (path: string, label: string) =>
      `<a href="${site}${path}" target="_blank" style="color:${BRAND.muted};text-decoration:underline;">${label}</a>`;
    return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="X-UA-Compatible" content="IE=edge" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<title>${escapeHtml(title)}</title>
<style>
  @media (max-width:620px) {
    .sv-px { padding-left:24px !important; padding-right:24px !important; }
    .sv-h1 { font-size:22px !important; line-height:30px !important; }
    .sv-code { font-size:30px !important; letter-spacing:6px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;width:100%;background:${BRAND.page};-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${BRAND.page};">${escapeHtml(preheader)}${PREHEADER_PAD}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND.page}" style="background:${BRAND.page};">
  <tr>
    <td align="center">
      <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
        <tr>
          <td class="sv-px" style="padding:40px 40px 0;">
            <a href="${site}" target="_blank" style="text-decoration:none;"><img src="${escapeHtml(this.logoUrl)}" width="208" height="62" alt="StockVirtue" style="display:block;width:208px;height:62px;margin-left:-8px;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:24px;font-weight:800;line-height:62px;color:${BRAND.green};" /></a>
          </td>
        </tr>
        <tr>
          <td class="sv-px" style="padding:28px 40px 8px;font-family:${FONT};">
            ${styleLinks(inner)}
          </td>
        </tr>
        <tr>
          <td class="sv-px" style="padding:24px 40px 44px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="border-top:1px solid ${BRAND.line};padding-top:24px;">
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                    <tr>
                      <td valign="middle" style="padding-right:12px;">
                        <a href="${site}" target="_blank"><img src="${escapeHtml(this.iconUrl)}" width="32" height="32" alt="" style="display:block;width:32px;height:32px;border:0;border-radius:8px;" /></a>
                      </td>
                      <td valign="middle" style="font-family:${FONT};">
                        <div style="font-size:14px;line-height:18px;font-weight:700;color:${BRAND.heading};">StockVirtue</div>
                        <div style="font-size:10px;line-height:16px;font-weight:600;letter-spacing:1.5px;text-transform:uppercase;color:${BRAND.muted};">${TAGLINE}</div>
                      </td>
                    </tr>
                  </table>
                  <p style="margin:16px 0 0;font-family:${FONT};font-size:12px;line-height:19px;color:${BRAND.muted};">StockVirtue is a stock-market simulator for learning: every trade uses virtual money, never real funds, and nothing here is investment advice.</p>
                  <p style="margin:12px 0 0;font-family:${FONT};font-size:12px;line-height:19px;color:${BRAND.muted};">${link('/privacy', 'Privacy notice')}&nbsp;&nbsp;&middot;&nbsp;&nbsp;${link('/terms', 'Terms')}&nbsp;&nbsp;&middot;&nbsp;&nbsp;${link('/contact', 'Contact us')}</p>
                  <p style="margin:12px 0 0;font-family:${FONT};font-size:11px;line-height:17px;color:${BRAND.faint};">This is an automated email, so replies aren't read. &copy; ${year} ${COMPANY}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td>
  </tr>
</table>
</body>
</html>`;
  }

  private codeEmail(opts: {
    heading: string;
    intro: string;
    code: string;
    minutes: number;
    preheader: string;
  }): string {
    const { heading, intro, code, minutes, preheader } = opts;
    const inner = `
      ${this.headingHtml(heading)}
      ${this.para(escapeHtml(intro))}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
        <tr>
          <td align="center" bgcolor="${BRAND.surface}" style="background:${BRAND.surface};border-radius:12px;padding:24px 12px;">
            <div class="sv-code" style="font-family:${MONO};font-size:36px;line-height:44px;font-weight:700;letter-spacing:10px;color:${BRAND.heading};padding-left:10px;">${escapeHtml(code)}</div>
          </td>
        </tr>
      </table>
      <p style="margin:0;font-family:${FONT};font-size:14px;line-height:22px;color:${BRAND.muted};">This code expires in <strong style="color:${BRAND.body};">${minutes} minute${minutes === 1 ? '' : 's'}</strong>. Never share it with anyone: StockVirtue staff will never ask you for it.</p>`;
    return this.layout(inner, preheader, heading);
  }
}

/** Gives links without a style of their own the brand colour. */
function styleLinks(html: string): string {
  return html.replace(
    /<a\s(?![^>]*\bstyle=)/gi,
    `<a style="color:${BRAND.green};font-weight:600;text-decoration:underline;" `,
  );
}

/// HTML-escape interpolated values so a crafted displayName / symbol can't
/// break out of the email markup.
export function escapeHtml(value: unknown): string {
  if (value == null) return '';
  const s =
    typeof value === 'string'
      ? value
      : typeof value === 'number' ||
          typeof value === 'boolean' ||
          typeof value === 'bigint'
        ? value.toString()
        : (JSON.stringify(value) ?? '');
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
