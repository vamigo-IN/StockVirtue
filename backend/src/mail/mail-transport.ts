import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { AppConfig } from '../config/configuration';
import {
  MAIL_GROUP_INFO,
  MAIL_STRATEGY_INFO,
  MailAccount,
  NoMailAccountFree,
  SmtpSettings,
  canSend,
  currentMailKind,
  mailGroupOf,
  mailPickOrder,
  readSmtpFailure,
} from './mail-accounts';
import { MailAccountsService } from './mail-accounts.service';
import { MailLane, MailMessage, cleanError } from './mail.types';

/** At most this many accounts are tried for one email. */
const MAX_ACCOUNTS_PER_EMAIL = 4;

interface Pool {
  smtp: SmtpSettings;
  transporter: nodemailer.Transporter;
}

const sameSmtp = (a: SmtpSettings, b: SmtpSettings) =>
  a.host === b.host &&
  a.port === b.port &&
  a.secure === b.secure &&
  a.user === b.user &&
  a.pass === b.pass;

/**
 * The SMTP side of outgoing email. There may be several accounts (see
 * mail-accounts.ts): each email goes from the first account in the order
 * the chosen way of picking gives (in order, taking turns, or least used
 * today), among those set to send its kind. An account at one of its limits
 * is skipped; one its provider refuses or slows down (rate, quota, sign-in,
 * no connection) rests for a while, and the next account is tried at once.
 * An answer about the address itself ends it: any account would get the
 * same.
 *
 * Each account has one pooled nodemailer transport per lane, so bulk mail
 * can never hold the connections a one-time code needs. Pooled connections:
 * without them every message pays a fresh TCP + TLS + AUTH handshake. A
 * transport opens no connection until its first message.
 *
 * With no account able to send, nothing is sent: MailService logs a line to
 * the console in development and refuses in production.
 */
@Injectable()
export class MailTransport implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(MailTransport.name);
  private readonly lanes: AppConfig['mail'];
  /** "{account id}:{lane}" → its pool. */
  private readonly pools = new Map<string, Pool>();
  private lastAnyWarn = 0;

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly accounts: MailAccountsService,
  ) {
    this.lanes = config.get('mail', { infer: true });
  }

  async onModuleInit(): Promise<void> {
    // Before the mail workers start (onApplicationBootstrap): whether this
    // process sends at all depends on the list.
    const { accounts, strategy } = await this.accounts.current();
    const active = accounts.filter(canSend);
    if (active.length > 0) {
      this.logger.log(
        `Email: ${active.length} active account(s) (${active.map((a) => a.label).join(', ')}); ` +
          `picked ${MAIL_STRATEGY_INFO[strategy].title.toLowerCase()}`,
      );
    }
  }

  /** True when some account can send (from the last list read). */
  get configured(): boolean {
    return this.accounts.peek().some(canSend);
  }

  /** Hands the email to an account's SMTP server; rejects with the last server error. */
  async deliver(lane: MailLane, message: MailMessage): Promise<void> {
    const kind = currentMailKind();
    const group = mailGroupOf(kind, lane);
    const { accounts, strategy } = await this.accounts.current();
    this.prune(accounts);
    const state = this.accounts.state;
    const sendable = accounts.filter(canSend);
    const look = await state.look(sendable.map((a) => a.id));
    const turn = strategy === 'round-robin' ? await state.turn(group) : 0;
    const plan = mailPickOrder({
      accounts,
      group,
      strategy,
      sentToday: (id) => look.sentToday.get(id) ?? 0,
      turn,
      resting: (id) => look.resting.has(id),
    });
    if (plan.anyAccount) this.warnAnyAccount(group);
    // Resting accounts go last: better one that may be slowed down than none.
    const candidates = [...plan.order, ...plan.resting];
    const full: string[] = [];
    let tried = 0;
    let lastErr: Error | undefined;
    for (const account of candidates) {
      if (tried >= MAX_ACCOUNTS_PER_EMAIL) break;
      const hit = await state.reserve(account);
      if (hit) {
        full.push(`“${account.label}” at its ${hit} limit`);
        continue;
      }
      tried++;
      try {
        await this.pool(account, lane).sendMail({
          from: account.smtp!.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
      } catch (err) {
        await state.release(account);
        const failure = readSmtpFailure(err);
        if (failure.kind === 'recipient') throw err;
        const text = cleanError(err);
        await state.failed(account, failure, text);
        this.logger.warn(
          `mail account="${account.label}" kind=${kind ?? '?'} couldn't send (${failure.kind}` +
            (failure.restMs > 0
              ? `; rests ${Math.round(failure.restMs / 60_000)} min`
              : '') +
            `): ${text}`,
        );
        lastErr = err instanceof Error ? err : new Error(text);
        continue;
      }
      void state.sent(account);
      if (tried > 1) {
        this.logger.log(
          `mail kind=${kind ?? '?'} sent from account "${account.label}" after ${tried - 1} other(s) couldn't`,
        );
      }
      return;
    }
    if (lastErr !== undefined) throw lastErr;
    throw new NoMailAccountFree(
      candidates.length === 0 ? 'no account is active' : full.join(', '),
    );
  }

  private warnAnyAccount(group: string): void {
    const now = Date.now();
    if (now - this.lastAnyWarn < 60_000) return;
    this.lastAnyWarn = now;
    this.logger.warn(
      `No active email account is set to send “${MAIL_GROUP_INFO[group as keyof typeof MAIL_GROUP_INFO].title}”; sending from any active account.`,
    );
  }

  /** The account's pool for a lane, rebuilt when its settings changed. */
  private pool(account: MailAccount, lane: MailLane): nodemailer.Transporter {
    const smtp = account.smtp!;
    const key = `${account.id}:${lane}`;
    const have = this.pools.get(key);
    if (have && sameSmtp(have.smtp, smtp)) return have.transporter;
    if (have) this.close(have);
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
      pool: true,
      maxConnections:
        lane === 'priority' ? this.lanes.priorityPool : this.lanes.bulkPool,
      maxMessages: 100,
      // Bound every stage so a hung or blackholed SMTP server can't pin a
      // connection (or a queue slot) for long.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    this.pools.set(key, { smtp, transporter });
    return transporter;
  }

  /** Closes the pools of accounts that were removed, paused or broke. */
  private prune(accounts: MailAccount[]): void {
    if (this.pools.size === 0) return;
    const live = new Set(accounts.filter(canSend).map((a) => a.id));
    for (const [key, pool] of this.pools) {
      if (live.has(key.slice(0, key.lastIndexOf(':')))) continue;
      this.close(pool);
      this.pools.delete(key);
    }
  }

  private close(pool: Pool): void {
    try {
      pool.transporter.close();
    } catch (err) {
      this.logger.warn(
        `Closing an SMTP pool failed: ${(err as Error).message}`,
      );
    }
  }

  onApplicationShutdown(): void {
    for (const pool of this.pools.values()) this.close(pool);
    this.pools.clear();
  }
}

/**
 * True for an SMTP answer that won't change on a retry: a 5xx reply (bad
 * address, rejected message) or a refused envelope. Authentication failures
 * (EAUTH) stay retryable: a provider hiccup or a password being rotated. So
 * does a 5xx that refuses the account rather than the email (a daily quota
 * reached, a sender not allowed): later, or from another account, it goes.
 */
export function isPermanentSmtpError(err: unknown): boolean {
  const e = err as { code?: string; responseCode?: number } | null;
  if (!e) return false;
  if (e.code === 'EAUTH') return false;
  const kind = readSmtpFailure(err).kind;
  if (kind === 'throttled' || kind === 'account') return false;
  if (e.code === 'EENVELOPE') return true;
  return (
    typeof e.responseCode === 'number' &&
    e.responseCode >= 500 &&
    e.responseCode < 600
  );
}
