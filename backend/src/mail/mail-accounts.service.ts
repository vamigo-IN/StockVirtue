import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import * as nodemailer from 'nodemailer';
import { SecretBoxService } from '../common/secret-box';
import { AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MailAccountState, MailAccountUse } from './mail-account-state';
import {
  EMPTY_MAIL_DOC,
  EnvSmtpAccount,
  MAIL_GROUP_INFO,
  MAIL_GROUPS,
  MailAccount,
  MailAccountForm,
  MailAccountsDoc,
  MailStrategy,
  StoredMailAccount,
  canSend,
  envDefaultAccount,
  envSlotOf,
  mergeMailAccounts,
  numberedSmtpAccounts,
  parseMailAccountsDoc,
  smtpVar,
  withEnvEntries,
} from './mail-accounts';
import { cleanError } from './mail.types';

/** Where the list is kept (site_config). */
export const MAIL_ACCOUNTS_KEY = 'mail.accounts';

/** How long a process uses the list it read (the worker sees a change within this). */
const CACHE_MS = 15_000;
/** After a failed read, the next try comes this soon. */
const RETRY_MS = 5_000;
/** One test email per account this often, at most. */
const TEST_GAP_MS = 10_000;
/** The most accounts the list holds. */
export const MAX_MAIL_ACCOUNTS = 50;

/** Someone saved the list after this page was drawn. */
export class StaleMailAccounts extends Error {
  constructor() {
    super(
      'The email accounts changed after you opened this page. Check the list and try again.',
    );
  }
}

/** A change the console can't make, with the reason in words. */
export class MailAccountRefused extends Error {}

export interface MailAccountsSnapshot {
  strategy: MailStrategy;
  accounts: MailAccount[];
  version: number;
}

/** The Email accounts page: the list with each account's recent use. */
export interface MailAccountsView {
  strategy: MailStrategy;
  version: number;
  rows: { account: MailAccount; use: MailAccountUse | null }[];
  warnings: string[];
  defaultFrom: string;
}

/**
 * The email accounts: the server's .env ones and those added in the admin
 * console, kept as one list in site_config ("mail.accounts") with how an
 * account is picked. Every sending process (the API and the worker) reads
 * it at most every 15 s; passwords are sealed with the secrets key and only
 * ever opened in memory.
 */
@Injectable()
export class MailAccountsService {
  private readonly logger = new Logger(MailAccountsService.name);
  private readonly env: EnvSmtpAccount[];
  readonly defaultFrom: string;
  /** Shared counts and rests (Redis). */
  readonly state: MailAccountState;
  private readonly envOnly: MailAccountsSnapshot;
  private cached: (MailAccountsSnapshot & { at: number }) | null = null;
  private loading: Promise<MailAccountsSnapshot> | null = null;
  private lastReadWarn = 0;
  private readonly lastTest = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppConfig, true>,
    private readonly secrets: SecretBoxService,
    @Optional() redis?: RedisService,
  ) {
    const smtp = config.get('smtp', { infer: true });
    this.defaultFrom = smtp.from;
    const first = envDefaultAccount(smtp);
    this.env = [
      ...(first ? [first] : []),
      ...numberedSmtpAccounts(process.env, smtp.from),
    ];
    this.state = new MailAccountState(redis?.client ?? null, this.logger);
    this.envOnly = {
      strategy: 'failover',
      accounts: this.merge(EMPTY_MAIL_DOC),
      version: 0,
    };
  }

  /** The last list read, or the .env's alone before the first read. */
  peek(): MailAccount[] {
    const c = this.cached;
    // An old list is read again in the background, so a process that hasn't
    // sent for a while still sees console changes. (The first read is
    // MailTransport's, at start.)
    if (c && Date.now() - c.at >= CACHE_MS) {
      void this.current().catch(() => undefined);
    }
    return (c ?? this.envOnly).accounts;
  }

  /** The list and how an account is picked (read at most every 15 s). */
  async current(): Promise<MailAccountsSnapshot> {
    const c = this.cached;
    if (c && Date.now() - c.at < CACHE_MS) return c;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async load(): Promise<MailAccountsSnapshot> {
    try {
      const { doc, version } = await this.read();
      const snap: MailAccountsSnapshot = {
        strategy: doc.strategy,
        accounts: this.merge(doc),
        version,
      };
      this.cached = { ...snap, at: Date.now() };
      return snap;
    } catch (err) {
      // The database didn't answer: keep sending from the last list read
      // (or the .env's), and look again soon.
      const now = Date.now();
      if (now - this.lastReadWarn >= 60_000) {
        this.lastReadWarn = now;
        this.logger.warn(
          `Couldn't read the email accounts (${(err as Error).message}); using the last list read.`,
        );
      }
      const keep = this.cached ?? { ...this.envOnly, at: 0 };
      this.cached = { ...keep, at: now - CACHE_MS + RETRY_MS };
      return keep;
    }
  }

  private async read(): Promise<{ doc: MailAccountsDoc; version: number }> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: MAIL_ACCOUNTS_KEY },
    });
    return row
      ? { doc: parseMailAccountsDoc(row.value), version: row.version }
      : { doc: EMPTY_MAIL_DOC, version: 0 };
  }

  private merge(doc: MailAccountsDoc): MailAccount[] {
    return mergeMailAccounts(
      doc,
      this.env,
      (sealed) => this.secrets.open(sealed, 'mail-account'),
      this.defaultFrom,
    );
  }

  // ─── The admin console ────────────────────────────────────────────

  /** The page: the list as saved now, with each account's recent use. */
  async view(): Promise<MailAccountsView> {
    const { doc, version } = await this.read();
    const accounts = this.merge(doc);
    const use = await this.state.use(accounts.map((a) => a.id));
    return {
      strategy: doc.strategy,
      version,
      rows: accounts.map((account) => ({
        account,
        use: use.get(account.id) ?? null,
      })),
      warnings: this.warnings(accounts),
      defaultFrom: this.defaultFrom,
    };
  }

  /** One account as saved now, with the list's version (null: no such account). */
  async account(
    id: string,
  ): Promise<{ account: MailAccount; version: number } | null> {
    const { doc, version } = await this.read();
    const account = this.merge(doc).find((a) => a.id === id);
    return account ? { account, version } : null;
  }

  private warnings(accounts: MailAccount[]): string[] {
    const active = accounts.filter(canSend);
    if (active.length === 0) {
      return [
        'No account can send email right now, so no email goes out (sign-in codes included). Add an account or make one active.',
      ];
    }
    return MAIL_GROUPS.filter(
      (g) => !active.some((a) => a.groups.includes(g)),
    ).map(
      (g) =>
        `No active account is set to send “${MAIL_GROUP_INFO[g].title}”, so those emails go from any active account.`,
    );
  }

  async setStrategy(strategy: MailStrategy, version: number): Promise<void> {
    await this.change(version, (doc) => ({ ...doc, strategy }));
  }

  /** Adds an account at the end of the list; returns its id. */
  async create(input: MailAccountForm, version: number): Promise<string> {
    if (!input.smtp?.pass) {
      throw new MailAccountRefused('A new account needs its password.');
    }
    const id = randomUUID();
    const smtp = input.smtp;
    await this.change(version, (doc) => {
      if (doc.accounts.length >= MAX_MAIL_ACCOUNTS) {
        throw new MailAccountRefused(
          `The list holds at most ${MAX_MAIL_ACCOUNTS} accounts.`,
        );
      }
      const added: StoredMailAccount = {
        id,
        label: input.label,
        enabled: input.enabled,
        limits: input.limits,
        groups: input.groups,
        smtp: {
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          user: smtp.user,
          passSealed: this.secrets.seal(smtp.pass, 'mail-account'),
          from: smtp.from,
        },
      };
      return { ...doc, accounts: [...doc.accounts, added] };
    });
    return id;
  }

  /**
   * Saves an account's form. A .env account keeps its settings from the
   * .env (only its name, limits, kinds and whether it's active change); a
   * console account keeps its saved password when none was typed.
   */
  async update(
    id: string,
    input: MailAccountForm,
    version: number,
  ): Promise<void> {
    await this.change(version, (doc) => {
      const at = doc.accounts.findIndex((a) => a.id === id);
      if (at < 0)
        throw new MailAccountRefused('That account no longer exists.');
      const before = doc.accounts[at];
      const next: StoredMailAccount = {
        ...before,
        label: input.label,
        enabled: input.enabled,
        limits: input.limits,
        groups: input.groups,
      };
      if (before.smtp && input.smtp) {
        next.smtp = {
          host: input.smtp.host,
          port: input.smtp.port,
          secure: input.smtp.secure,
          user: input.smtp.user,
          passSealed: input.smtp.pass
            ? this.secrets.seal(input.smtp.pass, 'mail-account')
            : before.smtp.passSealed,
          from: input.smtp.from,
        };
      }
      const accounts = [...doc.accounts];
      accounts[at] = next;
      return { ...doc, accounts };
    });
    // A saved change may well have fixed what made it rest.
    await this.state.wake(id);
  }

  async setEnabled(
    id: string,
    enabled: boolean,
    version: number,
  ): Promise<void> {
    await this.change(version, (doc) => {
      if (!doc.accounts.some((a) => a.id === id)) {
        throw new MailAccountRefused('That account no longer exists.');
      }
      return {
        ...doc,
        accounts: doc.accounts.map((a) =>
          a.id === id ? { ...a, enabled } : a,
        ),
      };
    });
    if (enabled) await this.state.wake(id);
  }

  async move(
    id: string,
    direction: 'up' | 'down',
    version: number,
  ): Promise<void> {
    await this.change(version, (doc) => {
      const at = doc.accounts.findIndex((a) => a.id === id);
      if (at < 0)
        throw new MailAccountRefused('That account no longer exists.');
      const to = direction === 'up' ? at - 1 : at + 1;
      if (to < 0 || to >= doc.accounts.length) return doc;
      const accounts = [...doc.accounts];
      [accounts[at], accounts[to]] = [accounts[to], accounts[at]];
      return { ...doc, accounts };
    });
  }

  /** Whether the console may delete it (one still in the .env can only be paused). */
  removable(id: string): boolean {
    const slot = envSlotOf(id);
    return slot === null || !this.env.some((e) => e.slot === slot);
  }

  /** Ends an account's rest at once (the console's "Use it again now"). */
  async wake(id: string): Promise<void> {
    await this.state.wake(id);
  }

  /**
   * Removes an account added here, or a .env one that's gone from the .env.
   * One still in the .env can only be paused here.
   */
  async remove(id: string, version: number): Promise<void> {
    const slot = envSlotOf(id);
    if (slot !== null && !this.removable(id)) {
      throw new MailAccountRefused(
        `This account is set in the server’s .env (${smtpVar('HOST', slot)} and the rest). Pause it here, or take its lines out of the .env and restart the API and the worker.`,
      );
    }
    await this.change(version, (doc) => {
      if (!doc.accounts.some((a) => a.id === id)) {
        throw new MailAccountRefused('That account no longer exists.');
      }
      return { ...doc, accounts: doc.accounts.filter((a) => a.id !== id) };
    });
  }

  /**
   * Sends a short test email from one account to `to` (the admin), straight
   * through its server (no queue, not counted). Throws MailAccountRefused
   * with the server's answer when it doesn't go.
   */
  async sendTest(id: string, to: string): Promise<void> {
    const found = await this.account(id);
    if (!found) throw new MailAccountRefused('That account no longer exists.');
    const { account } = found;
    if (!account.smtp) {
      throw new MailAccountRefused(
        account.problem ?? 'This account can’t send.',
      );
    }
    const now = Date.now();
    if (now - (this.lastTest.get(id) ?? 0) < TEST_GAP_MS) {
      throw new MailAccountRefused(
        'A test email just went from this account. Wait a few seconds before the next.',
      );
    }
    this.lastTest.set(id, now);
    const s = account.smtp;
    const transport = nodemailer.createTransport({
      host: s.host,
      port: s.port,
      secure: s.secure,
      auth: { user: s.user, pass: s.pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    try {
      await transport.sendMail({
        from: s.from,
        to,
        subject: 'StockVirtue: test email',
        text:
          `This test email was sent from the admin console through the email account “${account.label}” (${s.host}).\n\n` +
          'If it reached you, the account can send.',
      });
    } catch (err) {
      throw new MailAccountRefused(
        `The test email didn’t go: ${cleanError(err)}`,
      );
    } finally {
      transport.close();
    }
    await this.state.wake(id);
  }

  /**
   * Applies `edit` to the list saved at `version` (with an entry for every
   * .env account), refusing a change that would leave no account able to
   * send while one could before.
   */
  private async change(
    version: number,
    edit: (doc: MailAccountsDoc) => MailAccountsDoc,
  ): Promise<void> {
    const { doc, version: saved } = await this.read();
    if (saved !== version) throw new StaleMailAccounts();
    const before = withEnvEntries(doc, this.env);
    const after = edit(before);
    if (this.merge(before).some(canSend) && !this.merge(after).some(canSend)) {
      throw new MailAccountRefused(
        'At least one account has to stay active and able to send, or no email would go out (sign-in codes included).',
      );
    }
    await this.save(after, version);
  }

  /**
   * Saves the list at `version`. This process uses the saved list at once;
   * after a failure (someone else's change, or the database) the last list
   * stays in use and is read again on the next send.
   */
  private async save(doc: MailAccountsDoc, version: number): Promise<void> {
    const value = doc as unknown as Prisma.InputJsonValue;
    try {
      if (version === 0) {
        await this.prisma.siteConfig.create({
          data: { key: MAIL_ACCOUNTS_KEY, value, version: 1 },
        });
      } else {
        const res = await this.prisma.siteConfig.updateMany({
          where: { key: MAIL_ACCOUNTS_KEY, version },
          data: { value, version: { increment: 1 } },
        });
        if (res.count === 0) throw new StaleMailAccounts();
      }
    } catch (err) {
      if (this.cached) this.cached = { ...this.cached, at: 0 };
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new StaleMailAccounts();
      }
      throw err;
    }
    this.cached = {
      strategy: doc.strategy,
      accounts: this.merge(doc),
      version: version + 1,
      at: Date.now(),
    };
  }
}
