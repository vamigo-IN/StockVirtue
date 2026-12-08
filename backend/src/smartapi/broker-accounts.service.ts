import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { SecretBoxService } from '../common/secret-box';
import { AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import {
  BROKER_SERVICE_INFO,
  BROKER_SERVICES,
  BrokerAccountForm,
  BrokerAccountInfo,
  BrokerAccountsDoc,
  BrokerStrategy,
  EMPTY_BROKER_DOC,
  EnvBrokerAccount,
  StoredBrokerAccount,
  brokerSlotOf,
  brokerVar,
  envDefaultBroker,
  mergeBrokerAccounts,
  numberedBrokerAccounts,
  parseBrokerAccountsDoc,
  withEnvBrokerEntries,
} from './broker-accounts';

/** Where the list is kept (site_config). */
export const BROKER_ACCOUNTS_KEY = 'smartapi.accounts';

/** How long the list read is used (changes made in the console apply at once). */
const CACHE_MS = 60_000;
const RETRY_MS = 5_000;
export const MAX_BROKER_ACCOUNTS = 20;

export class StaleBrokerAccounts extends Error {
  constructor() {
    super(
      'The SmartAPI accounts changed after you opened this page. Check the list and try again.',
    );
  }
}

/** A change the console can't make, with the reason in words. */
export class BrokerAccountRefused extends Error {}

export interface BrokerAccountsSnapshot {
  strategy: BrokerStrategy;
  accounts: BrokerAccountInfo[];
  version: number;
}

/** An account that may be used: active, and able to sign in. */
export const brokerUsable = (a: BrokerAccountInfo) =>
  a.enabled && a.creds !== null;

/**
 * The SmartAPI accounts: the server's .env ones and those added in the
 * admin console, kept as one list in site_config ("smartapi.accounts") with
 * how an account is picked. Only the API process calls Angel One, so it
 * alone reads the list; a change made in the console reaches SmartApiService
 * at once (onChange). Keys, PINs and TOTP secrets are sealed with the
 * secrets key and only ever opened in memory.
 */
@Injectable()
export class BrokerAccountsService {
  private readonly logger = new Logger(BrokerAccountsService.name);
  private readonly env: EnvBrokerAccount[];
  private readonly envOnly: BrokerAccountsSnapshot;
  private cached: (BrokerAccountsSnapshot & { at: number }) | null = null;
  private loading: Promise<BrokerAccountsSnapshot> | null = null;
  private readonly listeners = new Set<() => void>();
  private lastReadWarn = 0;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppConfig, true>,
    private readonly secrets: SecretBoxService,
  ) {
    const first = envDefaultBroker(config.get('smartapi', { infer: true }));
    this.env = [
      ...(first ? [first] : []),
      ...numberedBrokerAccounts(process.env),
    ];
    this.envOnly = {
      strategy: 'failover',
      accounts: this.merge(EMPTY_BROKER_DOC),
      version: 0,
    };
  }

  /** The last list read, or the .env's alone before the first read. */
  peek(): BrokerAccountsSnapshot {
    return this.cached ?? this.envOnly;
  }

  /** The list and how an account is picked (read at most every minute). */
  async current(): Promise<BrokerAccountsSnapshot> {
    const c = this.cached;
    if (c && Date.now() - c.at < CACHE_MS) return c;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** Calls `listener` after every change saved here; returns the unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async load(): Promise<BrokerAccountsSnapshot> {
    try {
      const { doc, version } = await this.read();
      const snap: BrokerAccountsSnapshot = {
        strategy: doc.strategy,
        accounts: this.merge(doc),
        version,
      };
      this.cached = { ...snap, at: Date.now() };
      return snap;
    } catch (err) {
      const now = Date.now();
      if (now - this.lastReadWarn >= 60_000) {
        this.lastReadWarn = now;
        this.logger.warn(
          `Couldn't read the SmartAPI accounts (${(err as Error).message}); using the last list read.`,
        );
      }
      const keep = this.cached ?? { ...this.envOnly, at: 0 };
      this.cached = { ...keep, at: now - CACHE_MS + RETRY_MS };
      return keep;
    }
  }

  private async read(): Promise<{ doc: BrokerAccountsDoc; version: number }> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: BROKER_ACCOUNTS_KEY },
    });
    return row
      ? { doc: parseBrokerAccountsDoc(row.value), version: row.version }
      : { doc: EMPTY_BROKER_DOC, version: 0 };
  }

  private merge(doc: BrokerAccountsDoc): BrokerAccountInfo[] {
    return mergeBrokerAccounts(doc, this.env, (sealed) =>
      this.secrets.open(sealed, 'broker-account'),
    );
  }

  // ─── The admin console ────────────────────────────────────────────

  /** The list as saved now. */
  async view(): Promise<BrokerAccountsSnapshot & { warnings: string[] }> {
    const { doc, version } = await this.read();
    const accounts = this.merge(doc);
    return {
      strategy: doc.strategy,
      accounts,
      version,
      warnings: this.warnings(accounts),
    };
  }

  async account(
    id: string,
  ): Promise<{ account: BrokerAccountInfo; version: number } | null> {
    const { doc, version } = await this.read();
    const account = this.merge(doc).find((a) => a.id === id);
    return account ? { account, version } : null;
  }

  private warnings(accounts: BrokerAccountInfo[]): string[] {
    const active = accounts.filter(brokerUsable);
    if (active.length === 0) {
      return [
        'No account can sign in to Angel One right now, so there are no live prices, charts or quotes. Add an account or make one active.',
      ];
    }
    return BROKER_SERVICES.filter(
      (s) => !active.some((a) => a.services.includes(s)),
    ).map(
      (s) =>
        `No active account is set for “${BROKER_SERVICE_INFO[s].title}”, so any active account serves it.`,
    );
  }

  async setStrategy(strategy: BrokerStrategy, version: number): Promise<void> {
    await this.change(version, (doc) => ({ ...doc, strategy }));
  }

  async create(input: BrokerAccountForm, version: number): Promise<string> {
    const c = input.creds;
    if (!c?.apiKey || !c.pin || !c.totpSecret || !c.clientCode) {
      throw new BrokerAccountRefused(
        'A new account needs its client code, API key, PIN and TOTP secret.',
      );
    }
    const id = randomUUID();
    await this.change(version, (doc) => {
      if (doc.accounts.length >= MAX_BROKER_ACCOUNTS) {
        throw new BrokerAccountRefused(
          `The list holds at most ${MAX_BROKER_ACCOUNTS} accounts.`,
        );
      }
      this.refuseDuplicate(doc, c.clientCode, null);
      const added: StoredBrokerAccount = {
        id,
        label: input.label,
        enabled: input.enabled,
        services: input.services,
        creds: {
          clientCode: c.clientCode,
          apiKeySealed: this.secrets.seal(c.apiKey, 'broker-account'),
          pinSealed: this.secrets.seal(c.pin, 'broker-account'),
          totpSealed: this.secrets.seal(c.totpSecret, 'broker-account'),
        },
      };
      return { ...doc, accounts: [...doc.accounts, added] };
    });
    return id;
  }

  /**
   * Saves an account's form. A .env account keeps its keys from the .env;
   * a console account keeps each saved secret left blank.
   */
  async update(
    id: string,
    input: BrokerAccountForm,
    version: number,
  ): Promise<void> {
    await this.change(version, (doc) => {
      const at = doc.accounts.findIndex((a) => a.id === id);
      if (at < 0) {
        throw new BrokerAccountRefused('That account no longer exists.');
      }
      const before = doc.accounts[at];
      const next: StoredBrokerAccount = {
        ...before,
        label: input.label,
        enabled: input.enabled,
        services: input.services,
      };
      if (before.creds && input.creds) {
        const c = input.creds;
        this.refuseDuplicate(doc, c.clientCode, id);
        next.creds = {
          clientCode: c.clientCode,
          apiKeySealed: c.apiKey
            ? this.secrets.seal(c.apiKey, 'broker-account')
            : before.creds.apiKeySealed,
          pinSealed: c.pin
            ? this.secrets.seal(c.pin, 'broker-account')
            : before.creds.pinSealed,
          totpSealed: c.totpSecret
            ? this.secrets.seal(c.totpSecret, 'broker-account')
            : before.creds.totpSealed,
        };
      }
      const accounts = [...doc.accounts];
      accounts[at] = next;
      return { ...doc, accounts };
    });
  }

  async setEnabled(
    id: string,
    enabled: boolean,
    version: number,
  ): Promise<void> {
    await this.change(version, (doc) => {
      if (!doc.accounts.some((a) => a.id === id)) {
        throw new BrokerAccountRefused('That account no longer exists.');
      }
      return {
        ...doc,
        accounts: doc.accounts.map((a) =>
          a.id === id ? { ...a, enabled } : a,
        ),
      };
    });
  }

  async move(
    id: string,
    direction: 'up' | 'down',
    version: number,
  ): Promise<void> {
    await this.change(version, (doc) => {
      const at = doc.accounts.findIndex((a) => a.id === id);
      if (at < 0) {
        throw new BrokerAccountRefused('That account no longer exists.');
      }
      const to = direction === 'up' ? at - 1 : at + 1;
      if (to < 0 || to >= doc.accounts.length) return doc;
      const accounts = [...doc.accounts];
      [accounts[at], accounts[to]] = [accounts[to], accounts[at]];
      return { ...doc, accounts };
    });
  }

  /** Whether the console may delete it (one still in the .env can only be paused). */
  removable(id: string): boolean {
    const slot = brokerSlotOf(id);
    return slot === null || !this.env.some((e) => e.slot === slot);
  }

  async remove(id: string, version: number): Promise<void> {
    const slot = brokerSlotOf(id);
    if (slot !== null && !this.removable(id)) {
      throw new BrokerAccountRefused(
        `This account is set in the server’s .env (${brokerVar('KEY', slot)} and the rest). Pause it here, or take its lines out of the .env and restart the API.`,
      );
    }
    await this.change(version, (doc) => {
      if (!doc.accounts.some((a) => a.id === id)) {
        throw new BrokerAccountRefused('That account no longer exists.');
      }
      return { ...doc, accounts: doc.accounts.filter((a) => a.id !== id) };
    });
  }

  /** Two entries for one Angel One account would share its limits while counting them twice. */
  private refuseDuplicate(
    doc: BrokerAccountsDoc,
    clientCode: string,
    self: string | null,
  ): void {
    const codes = this.merge(doc)
      .filter((a) => a.id !== self)
      .map((a) => a.clientCode?.toUpperCase());
    if (codes.includes(clientCode.toUpperCase())) {
      throw new BrokerAccountRefused(
        'That client code is already in the list. Angel One counts its limits per account, so one account added twice wouldn’t give more room.',
      );
    }
  }

  private async change(
    version: number,
    edit: (doc: BrokerAccountsDoc) => BrokerAccountsDoc,
  ): Promise<void> {
    const { doc, version: saved } = await this.read();
    if (saved !== version) throw new StaleBrokerAccounts();
    const before = withEnvBrokerEntries(doc, this.env);
    const after = edit(before);
    if (
      this.merge(before).some(brokerUsable) &&
      !this.merge(after).some(brokerUsable)
    ) {
      throw new BrokerAccountRefused(
        'At least one account has to stay active and able to sign in, or there would be no market data.',
      );
    }
    await this.save(after, version);
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (err) {
        this.logger.warn(
          `A SmartAPI accounts listener failed: ${(err as Error).message}`,
        );
      }
    }
  }

  /**
   * Saves the list at `version`; the saved list is used at once. After a
   * failure the last list stays in use and is read again.
   */
  private async save(doc: BrokerAccountsDoc, version: number): Promise<void> {
    const value = doc as unknown as Prisma.InputJsonValue;
    try {
      if (version === 0) {
        await this.prisma.siteConfig.create({
          data: { key: BROKER_ACCOUNTS_KEY, value, version: 1 },
        });
      } else {
        const res = await this.prisma.siteConfig.updateMany({
          where: { key: BROKER_ACCOUNTS_KEY, version },
          data: { value, version: { increment: 1 } },
        });
        if (res.count === 0) throw new StaleBrokerAccounts();
      }
    } catch (err) {
      if (this.cached) this.cached = { ...this.cached, at: 0 };
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new StaleBrokerAccounts();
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
