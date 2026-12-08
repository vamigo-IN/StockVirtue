import { Logger } from '@nestjs/common';
import type { AxiosInstance } from 'axios';
import {
  BROKER_SERVICES,
  BrokerCredentials,
  BrokerService,
} from './broker-accounts';
import { BrokerBreaker } from './smartapi.breaker';
import { SmartApiRateLimiter } from './smartapi.rate-limiter';
import type { LoginData } from './smartapi.types';

/** The HTTP calls an account makes (an axios instance, or a test's fake). */
export type BrokerHttp = Pick<AxiosInstance, 'post' | 'get'>;

/**
 * One SmartAPI account at work: its client (signed with its API key), its
 * session, and its own pacing and pauses, since Angel One counts its limits
 * per account (client code).
 */
export class BrokerAccount {
  enabled = true;
  services: ReadonlySet<BrokerService> = new Set(BROKER_SERVICES);
  /** In-memory mirror of the Redis session, so a call needn't ask Redis. */
  sessionCache: { data: LoginData; at: number } | null = null;
  loginInFlight: Promise<LoginData> | null = null;
  /** When Angel One last answered one of its calls (for the console). */
  lastOkAt: number | null = null;
  /** Its last failure, in a few words (for the console). */
  lastError: { at: number; text: string } | null = null;

  constructor(
    readonly id: string,
    public label: string,
    readonly creds: BrokerCredentials,
    readonly http: BrokerHttp,
    readonly limiter: SmartApiRateLimiter,
    readonly breaker: BrokerBreaker,
    /** Where its session is kept in Redis. */
    readonly sessionKey: string,
    /** Where its pacing is kept across restarts. */
    readonly pacingKey: string,
  ) {}

  /** Whether it can sign in (the .env account may lack its PIN in development). */
  get canSignIn(): boolean {
    return !!(this.creds.pin && this.creds.totpSecret && this.creds.clientCode);
  }

  /** Whether it's set to serve `service` (null: every account's own, the login). */
  serves(service: BrokerService | null): boolean {
    return service === null || this.services.has(service);
  }

  sameCreds(c: BrokerCredentials): boolean {
    return (
      this.creds.apiKey === c.apiKey &&
      this.creds.clientCode === c.clientCode &&
      this.creds.pin === c.pin &&
      this.creds.totpSecret === c.totpSecret
    );
  }
}

/**
 * A logger whose lines name the account, once there is more than one
 * (with one account the lines read as they always have).
 */
export class AccountLogger extends Logger {
  constructor(
    context: string,
    private readonly name: () => string,
    private readonly several: () => boolean,
  ) {
    super(context);
  }

  private tag(message: unknown): unknown {
    return this.several() && typeof message === 'string'
      ? `${message} [${this.name()}]`
      : message;
  }

  override log(message: unknown, ...rest: unknown[]): void {
    super.log(this.tag(message), ...rest);
  }

  override warn(message: unknown, ...rest: unknown[]): void {
    super.warn(this.tag(message), ...rest);
  }

  override error(message: unknown, ...rest: unknown[]): void {
    super.error(this.tag(message), ...rest);
  }
}
