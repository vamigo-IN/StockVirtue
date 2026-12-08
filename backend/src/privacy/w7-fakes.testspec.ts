/**
 * LOCAL TEST HELPER (never staged): in-memory stand-ins for Prisma and Redis
 * used by the W7 M7.3 / M7.3g specs (privacy notice versions, consent, the
 * app notice gate, the privacy notice publish). The name ends in "spec.ts" so
 * tsconfig.build.json leaves it out of the build; it isn't ".spec.ts", so
 * jest doesn't run it as a suite.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Prisma } from '@prisma/client';
import type { StaffPrincipal } from '../staff/staff-request';

export type Row = Record<string, any>;

export const clone = <T>(v: T): T => structuredClone(v);

export function match(row: Row, where?: Row): boolean {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (k === 'OR') {
      if (!(cond as Row[]).some((w) => match(row, w))) return false;
      continue;
    }
    if (k === 'NOT') {
      if (match(row, cond as Row)) return false;
      continue;
    }
    const v = row[k];
    if (cond !== null && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('not' in cond) {
        if (cond.not === null ? v === null || v === undefined : v === cond.not || v === null || v === undefined) return false;
      }
      if ('in' in cond && !(cond.in as unknown[]).includes(v)) return false;
      if ('has' in cond && !(Array.isArray(v) && v.includes(cond.has))) return false;
      if ('startsWith' in cond && !(typeof v === 'string' && v.startsWith(cond.startsWith))) return false;
      if ('gte' in cond && !(v instanceof Date && v.getTime() >= (cond.gte as Date).getTime())) return false;
      continue;
    }
    if (v !== cond) return false;
  }
  return true;
}

export function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    if (v === Prisma.DbNull || v === Prisma.JsonNull) row[k] = null;
    else if (v && typeof v === 'object' && !Array.isArray(v) && 'increment' in v) row[k] = (row[k] ?? 0) + v.increment;
    else row[k] = clone(v);
  }
}

const missingTable = () => Object.assign(new Error('The table `privacy_notice_versions` does not exist'), { code: 'P2021' });

/** The Prisma calls the W7 privacy code makes, in memory. */
export class MemoryDb {
  users: Row[] = [];
  consents: Row[] = [];
  siteConfigs: Row[] = [];
  noticeVersions: Row[] = [];
  cookieVersions: Row[] = [];
  content: Row[] = [];
  revisions: Row[] = [];
  staff: Row[] = [];
  settings: Row = { id: 'singleton', contactEmail: '', config: {} };
  raw: string[] = [];
  /** The W7 tables are missing (P2021 on every read). */
  tablesMissing = false;
  private n = 0;
  private seq = 0;

  uuid() {
    this.n += 1;
    return `00000000-0000-4000-8000-${String(this.n).padStart(12, '0')}`;
  }

  addVersion(id: string, extra: Row = {}) {
    this.seq += 1;
    this.noticeVersions.push({
      id,
      seq: this.seq,
      materialAt: new Date('2026-11-03T00:00:00+05:30'),
      summaryEn: '',
      summaryHi: '',
      announce: id !== '2026-11',
      affectsAnalytics: false,
      affectsCookies: false,
      publishedById: null,
      publishedByEmail: 'seed',
      createdAt: new Date(),
      ...extra,
    });
  }

  addUser(extra: Row = {}): Row {
    const u: Row = {
      id: this.uuid(),
      status: 'ACTIVE',
      noticeVersion: '2026-11',
      noticeAcceptedAt: new Date('2026-11-04T00:00:00Z'),
      adultConfirmedAt: new Date('2026-11-04T00:00:00Z'),
      analyticsConsent: false,
      tradeEmailsOptIn: false,
      lastLoginAt: new Date(),
      ...extra,
    };
    this.users.push(u);
    return u;
  }

  private withRev(r: Row | undefined, include?: Row) {
    if (!r) return null;
    const out = clone(r);
    if (include?.publishedRevision) out.publishedRevision = clone(this.revisions.find((x) => x.id === r.publishedRevisionId) ?? null);
    return out;
  }

  $transaction = async (fn: any) => (typeof fn === 'function' ? fn(this) : Promise.all(fn));
  $executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    this.raw.push(strings.join('?') + ' ' + JSON.stringify(values));
    return 1;
  };
  $queryRaw = async (strings: TemplateStringsArray) =>
    strings.join('?').includes('to_regclass') ? [{ ok: !this.tablesMissing }] : [];

  user = {
    findUnique: async ({ where }: Row) => clone(this.users.find((u) => match(u, where)) ?? null),
    findMany: async ({ where }: Row = {}) => this.users.filter((u) => match(u, where)).map(clone),
    count: async ({ where }: Row = {}) => this.users.filter((u) => match(u, where)).length,
    update: async ({ where, data }: Row) => {
      const u = this.users.find((x) => match(x, where));
      if (!u) throw Object.assign(new Error('not found'), { code: 'P2025' });
      apply(u, data);
      return clone(u);
    },
  };
  consentRecord = {
    create: async ({ data }: Row) => {
      const r = { id: this.uuid(), createdAt: new Date(), adultDeclared: false, granted: [], refused: [], ...clone(data) };
      this.consents.push(r);
      return clone(r);
    },
    findMany: async ({ where }: Row = {}) => this.consents.filter((r) => match(r, where)).map(clone),
  };
  siteConfig = {
    findUnique: async ({ where }: Row) => clone(this.siteConfigs.find((r) => r.key === where.key) ?? null),
    upsert: async ({ where, create, update }: Row) => {
      let r = this.siteConfigs.find((x) => x.key === where.key);
      if (!r) {
        r = { ...clone(create), updatedAt: new Date() };
        this.siteConfigs.push(r);
      } else {
        apply(r, update);
        r.updatedAt = new Date();
      }
      return clone(r);
    },
  };
  privacyNoticeVersion = {
    findMany: async ({ where, orderBy }: Row = {}) => {
      if (this.tablesMissing) throw missingTable();
      const rows = this.noticeVersions.filter((r) => match(r, where)).map(clone);
      rows.sort((a, b) => (orderBy?.seq === 'desc' ? b.seq - a.seq : a.seq - b.seq));
      return rows;
    },
    create: async ({ data }: Row) => {
      if (this.tablesMissing) throw missingTable();
      if (this.noticeVersions.some((v) => v.id === data.id)) throw Object.assign(new Error('Unique'), { code: 'P2002' });
      this.seq += 1;
      const row = { seq: this.seq, createdAt: new Date(), publishedById: null, ...clone(data) };
      this.noticeVersions.push(row);
      return clone(row);
    },
    createMany: async ({ data }: Row) => {
      for (const d of data as Row[]) if (!this.noticeVersions.some((v) => v.id === d.id)) this.addVersion(d.id, d);
      return { count: 1 };
    },
  };
  cookieConsentVersion = {
    findFirst: async () => {
      if (this.tablesMissing) throw missingTable();
      return clone([...this.cookieVersions].sort((a, b) => b.version - a.version)[0] ?? null);
    },
    create: async ({ data }: Row) => {
      this.cookieVersions.push({ createdAt: new Date(), ...clone(data) });
      return clone(data);
    },
  };
  siteContent = {
    findUnique: async ({ where, include }: Row) => this.withRev(this.content.find((r) => match(r, where)), include),
    findMany: async ({ where, include }: Row = {}) => this.content.filter((r) => match(r, where)).map((r) => this.withRev(r, include)),
    create: async ({ data }: Row) => {
      const row: Row = {
        id: this.uuid(),
        status: 'DRAFT',
        slug: null,
        draft: null,
        draftVersion: 0,
        draftRestoredFromId: null,
        publishedRevisionId: null,
        schemaVersion: 1,
        ...clone(data),
      };
      this.content.push(row);
      return clone(row);
    },
    update: async ({ where, data }: Row) => {
      const r = this.content.find((x) => match(x, where));
      if (!r) throw Object.assign(new Error('not found'), { code: 'P2025' });
      apply(r, data);
      return clone(r);
    },
  };
  siteContentRevision = {
    findUnique: async ({ where }: Row) => clone(this.revisions.find((r) => match(r, where)) ?? null),
    aggregate: async ({ where }: Row) => {
      const ns = this.revisions.filter((r) => match(r, where)).map((r) => r.number as number);
      return { _max: { number: ns.length ? Math.max(...ns) : null } };
    },
    create: async ({ data }: Row) => {
      const rev: Row = {
        id: this.uuid(),
        summary: '',
        summaryHi: '',
        noticeVersion: null,
        dateLabel: null,
        liveValues: null,
        factsSnapshot: null,
        restoredFromId: null,
        announcedAt: null,
        announcedVia: null,
        publishedById: null,
        publishedByEmail: '',
        publishedAt: new Date(),
      };
      apply(rev, data);
      this.revisions.push(rev);
      return clone(rev);
    },
  };
  siteSetting = {
    findUnique: async () => clone(this.settings),
  };
  staffProfile = {
    findUnique: async ({ where }: Row) => clone(this.staff.find((s) => s.id === where.id) ?? null),
    findMany: async () => this.staff.map((s) => ({ user: { emailAlias: s.email } })),
  };
  mediaAsset = { findMany: async () => [], count: async () => 0 };
  newsCategory = { findMany: async () => [] };
}

/** A Redis stand-in: keys, INCR, and pub/sub shared by every client of one bus. */
export class FakeRedisBus {
  keys = new Map<string, string>();
  down = false;
  /** Drop published messages (the "lost message" case). */
  dropMessages = false;
  private subscribers = new Set<FakeSubscriber>();

  client(): any {
    const bus = this;
    const guard = () => {
      if (bus.down) throw new Error('Redis is down');
    };
    return {
      get: async (k: string) => (guard(), bus.keys.get(k) ?? null),
      incr: async (k: string) => {
        guard();
        const v = Number(bus.keys.get(k) ?? '0') + 1;
        bus.keys.set(k, String(v));
        return v;
      },
      publish: async (channel: string, message: string) => {
        guard();
        if (bus.dropMessages) return 0;
        let n = 0;
        for (const s of bus.subscribers) if (s.channels.has(channel)) (s.deliver(channel, message), n++);
        return n;
      },
      duplicate: () => {
        const s = new FakeSubscriber(bus);
        bus.subscribers.add(s);
        return s;
      },
    };
  }

  remove(s: FakeSubscriber) {
    this.subscribers.delete(s);
  }
}

export class FakeSubscriber {
  channels = new Set<string>();
  private handlers: ((channel: string, message: string) => void)[] = [];
  constructor(private readonly bus: FakeRedisBus) {}
  on(event: string, fn: (channel: string, message: string) => void) {
    if (event === 'message') this.handlers.push(fn);
    return this;
  }
  async subscribe(channel: string) {
    this.channels.add(channel);
    return 1;
  }
  deliver(channel: string, message: string) {
    for (const h of this.handlers) h(channel, message);
  }
  async quit() {
    this.bus.remove(this);
    return 'OK';
  }
  disconnect() {
    this.bus.remove(this);
  }
}

export const staffActor = (id: string, permissions: string[], roles: string[] = []): StaffPrincipal => ({
  sessionId: `s-${id}`,
  staffId: `staff-${id}`,
  userId: `user-${id}`,
  email: `${id}@sv.test`,
  displayName: id,
  roles,
  permissions: new Set(permissions),
  ip: null,
  userAgent: null,
});

export const CHIEF = staffActor('chief', [], ['SUPER_ADMIN']);
export const ADMIN = staffActor('admin', ['site.manage', 'legal.manage', 'settings.read', 'privacy.manage']);
export const VIEWER = staffActor('viewer', ['settings.read']);
export const CLIENT = { ip: '127.0.0.1', userAgent: 'jest' };

/** A config stand-in for ConfigService.get(). */
export const fakeConfig = (over: Row = {}) => ({
  get: (k: string) =>
    ({
      privacy: { inactiveYears: 3, requireSignupConsent: false, noticeGateDisabled: false, ...(over.privacy ?? {}) },
      site: { publicUrl: '', adminKey: 'k', ...(over.site ?? {}) },
      newsroom: { portalUrl: 'http://localhost:3101/admin', ...(over.newsroom ?? {}) },
      jwt: { accessSecret: 'a', refreshSecret: 'r', accessTtl: 900, refreshTtl: 86400 },
    })[k],
});

/** Lets pending promise callbacks run (the reload chain, message handlers). */
export const flush = async (times = 5) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setImmediate(r));
};
