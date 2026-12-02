import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { AppConfig } from '../config/configuration';
import { MailLane, MailMessage } from './mail.types';

/**
 * The SMTP side of outgoing email: one pooled nodemailer transport per lane,
 * so bulk mail can never hold the connections a one-time code needs.
 *
 * Pooled connections: without them every message pays a fresh TCP + TLS +
 * AUTH handshake, which against a hosted SMTP provider is most of the send
 * latency. A transport opens no connection until its first message, so the
 * API's bulk pool (used only when Redis is down) costs nothing otherwise.
 *
 * Without SMTP_HOST/USER/PASS nothing is sent: MailService logs a line to the
 * console in development and refuses in production.
 */
@Injectable()
export class MailTransport implements OnApplicationShutdown {
  private readonly logger = new Logger(MailTransport.name);
  private readonly transports: Record<MailLane, nodemailer.Transporter> | null;
  private readonly from: string;
  readonly configured: boolean;

  constructor(config: ConfigService<AppConfig, true>) {
    const smtp = config.get('smtp', { infer: true });
    const lanes = config.get('mail', { infer: true });
    this.from = smtp.from;
    if (!smtp.host || !smtp.user || !smtp.pass) {
      this.configured = false;
      this.transports = null;
      return;
    }
    const pool = (maxConnections: number) =>
      nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        auth: { user: smtp.user, pass: smtp.pass },
        pool: true,
        maxConnections,
        maxMessages: 100,
        // Bound every stage so a hung or blackholed SMTP server can't pin a
        // connection (or a queue slot) for long.
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      });
    this.transports = {
      priority: pool(lanes.priorityPool),
      bulk: pool(lanes.bulkPool),
    };
    this.configured = true;
  }

  /** Hands the email to the SMTP server; rejects with nodemailer's error. */
  async deliver(lane: MailLane, message: MailMessage): Promise<void> {
    if (!this.transports) throw new Error('SMTP is not configured');
    await this.transports[lane].sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }

  onApplicationShutdown(): void {
    if (!this.transports) return;
    for (const t of Object.values(this.transports)) {
      try {
        t.close();
      } catch (err) {
        this.logger.warn(
          `Closing an SMTP pool failed: ${(err as Error).message}`,
        );
      }
    }
  }
}

/**
 * True for an SMTP answer that won't change on a retry: a 5xx reply (bad
 * address, rejected message) or a refused envelope. Authentication failures
 * (EAUTH) stay retryable: a provider hiccup or a password being rotated.
 */
export function isPermanentSmtpError(err: unknown): boolean {
  const e = err as { code?: string; responseCode?: number } | null;
  if (!e) return false;
  if (e.code === 'EENVELOPE') return true;
  if (e.code === 'EAUTH') return false;
  return (
    typeof e.responseCode === 'number' &&
    e.responseCode >= 500 &&
    e.responseCode < 600
  );
}
