// LOCAL TEST FILE (W7 M7.2, addendum §2.3, §4, §7, §10.1 "site-content.service.spec.ts",
// with the seeds' publish cases of "legal-doc.spec.ts" and the service cases of
// "custom-pages.spec.ts"): run it, never stage it. The privacy-notice publish
// (minor/material) is M7.3's and is not tested here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import type { StaffPrincipal } from '../staff/staff-request';
import { SiteService } from '../site/site.service';
import { contentHash } from './canonical';
import { CookieConsentService } from './cookie-consent.service';
import { LegalRecordService } from './legal-record.service';
import { FIXED_ITEMS, LEGAL_KEYS, type LegalKey } from './registry';
import { LOCKED_DEFAULTS, SCHEMA_VERSION } from './schemas';
import { SiteContentSeeder } from './site-content.seeder';
import { SiteContentService } from './site-content.service';
import { announcementProblem, TERMS_MIN_NOTICE_DAYS } from './terms-notice';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const clone = <T>(v: T): T => structuredClone(v);

function match(row: Row, where?: Row): boolean {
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
      if ('not' in cond && (cond.not === null ? v === null || v === undefined : v === cond.not)) return false;
      if ('in' in cond && !(cond.in as unknown[]).includes(v)) return false;
      if ('has' in cond && !(Array.isArray(v) && v.includes(cond.has))) return false;
      continue;
    }
    if (v !== cond) return false;
  }
  return true;
}

function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    if (v === Prisma.DbNull || v === Prisma.JsonNull) row[k] = null;
    else if (v && typeof v === 'object' && !Array.isArray(v) && 'increment' in v) row[k] = (row[k] ?? 0) + v.increment;
    else row[k] = clone(v);
  }
}

/** The Prisma calls SiteContentService and LegalRecordService make, in memory. */
class FakeDb {
  content: Row[] = [];
  revisions: Row[] = [];
  settings: Row = { id: 'singleton', contactEmail: '', config: {} };
  raw: string[] = [];
  private n = 0;
  private uuid() {
    this.n += 1;
    return `00000000-0000-4000-8000-${String(this.n).padStart(12, '0')}`;
  }
  private withRev(r: Row | undefined, include?: Row) {
    if (!r) return null;
    const out = clone(r);
    if (include?.publishedRevision) out.publishedRevision = clone(this.revisions.find((x) => x.id === r.publishedRevisionId) ?? null);
    return out;
  }
  $transaction = async (fn: (tx: FakeDb) => Promise<unknown>) => fn(this);
  $executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    this.raw.push(strings.join('?') + ' ' + JSON.stringify(values));
    return 1;
  };
  $queryRaw = async (strings: TemplateStringsArray) => (strings.join('?').includes('to_regclass') ? [{ ok: !this.tablesMissing }] : []);
  siteContent = {
    findUnique: async ({ where, include }: Row) => this.withRev(this.content.find((r) => match(r, where)), include),
    findFirst: async ({ where, include }: Row) => this.withRev(this.content.find((r) => match(r, where)), include),
    findMany: async ({ where, include }: Row = {}) => this.content.filter((r) => match(r, where)).map((r) => this.withRev(r, include)),
    create: async ({ data }: Row) => {
      const id = data.id ?? this.uuid();
      if (this.content.some((r) => r.key === (data.key ?? id) || (data.slug && r.slug === data.slug))) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      const row: Row = {
        id,
        status: 'DRAFT',
        slug: null,
        previousSlugs: [],
        draft: null,
        draftVersion: 0,
        draftUpdatedAt: null,
        draftUpdatedById: null,
        draftRestoredFromId: null,
        publishedRevisionId: null,
        createdById: null,
        createdAt: new Date(),
        ...clone(data),
      };
      row.key = data.key ?? id;
      if (data.draft === Prisma.DbNull) row.draft = null;
      this.content.push(row);
      return clone(row);
    },
    updateMany: async ({ where, data }: Row) => {
      const rows = this.content.filter((r) => match(r, where));
      rows.forEach((r) => apply(r, data));
      return { count: rows.length };
    },
    update: async ({ where, data }: Row) => {
      const r = this.content.find((x) => match(x, where));
      if (!r) throw Object.assign(new Error('not found'), { code: 'P2025' });
      apply(r, data);
      return clone(r);
    },
  };
  siteContentRevision = {
    findMany: async ({ where }: Row) => this.revisions.filter((r) => match(r, where)).sort((a, b) => b.number - a.number).map(clone),
    findFirst: async ({ where }: Row) => clone(this.revisions.find((r) => match(r, where)) ?? null),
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
      if (this.revisions.some((r) => r.contentId === rev.contentId && r.number === rev.number)) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      this.revisions.push(rev);
      return clone(rev);
    },
  };
  siteSetting = {
    findUnique: async () => clone(this.settings),
    upsert: async ({ update }: Row) => {
      this.settings = { ...this.settings, ...clone(update) };
      return clone(this.settings);
    },
  };
  mediaAsset = { findMany: async () => [], count: async () => 0 };
  cookieVersions: Row[] = [];
  cookieConsentVersion = {
    findFirst: async () => clone([...this.cookieVersions].sort((a, b) => b.version - a.version)[0] ?? null),
    create: async ({ data }: Row) => (this.cookieVersions.push(clone(data)), clone(data)),
  };
  noticeVersions: Row[] = [];
  privacyNoticeVersion = {
    createMany: async ({ data }: Row) => {
      for (const d of data as Row[]) if (!this.noticeVersions.some((v) => v.id === d.id)) this.noticeVersions.push(clone(d));
      return { count: 1 };
    },
  };
  tablesMissing = false;
  staffProfile = { findMany: async () => [] };
  newsCategory = { findMany: async () => [] };
}

const SETTINGS_CONFIG = {
  analytics: { ga4Id: 'G-TEST12345', gtmId: '', metaPixelId: '', clarityId: '' },
  ads: { adsenseClient: 'ca-pub-0000000000000000', autoAds: true, adsTxt: '', withoutConsent: 'non_personalised' },
  privacy: {
    legalName: 'Vamigo Media (OPC) Pvt. Ltd.',
    postalAddress: 'Pune, Maharashtra',
    officerName: 'Ravi Menon',
    officerEmail: 'grievance@stockvirtue.test',
    officerPhone: '+91 98765 43210',
    responseDays: 30,
  },
};

const actor = (id: string, permissions: string[], roles: string[] = []): StaffPrincipal => ({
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
const CHIEF = actor('chief', [], ['SUPER_ADMIN']);
const ADMIN = actor('admin', ['site.manage', 'legal.manage', 'settings.read']);
const SITE_ONLY = actor('site', ['site.manage', 'settings.read']);
const VIEWER = actor('viewer', ['settings.read']);
const WRITER = actor('writer', ['news.create']);
const CLIENT = { ip: '127.0.0.1', userAgent: 'jest' } as never;

interface SeedFile {
  key: LegalKey;
  revision: { dateShown: string; dateLabel: string | null; noticeVersion: string | null };
  content: Row;
}
const seedFile = (k: LegalKey): SeedFile => JSON.parse(readFileSync(join(__dirname, 'seed', 'legal', `${k}.json`), 'utf8')) as SeedFile;

function setup() {
  const db = new FakeDb();
  db.settings = { id: 'singleton', contactEmail: '', config: clone(SETTINGS_CONFIG) };
  const audits: Row[] = [];
  const tags: string[][] = [];
  const audit = { record: async (e: Row) => void audits.push(e) };
  const cache = { invalidate: async (_reason: string, t: string[]) => void tags.push(t) };
  const legal = new LegalRecordService(db as never, audit as never, { get: () => ({ publicUrl: '' }) } as never);
  const media = { readyIds: async (ids: string[]) => new Set(ids) };
  const svc = new SiteContentService(db as never, audit as never, cache as never, legal, media as never);
  /** The five legal documents as the seeder writes them (revision 1). */
  const seedLegal = async () => {
    for (const key of LEGAL_KEYS) {
      const f = seedFile(key);
      const row = await db.siteContent.create({
        data: { key, kind: 'LEGAL', status: 'LIVE', lang: FIXED_ITEMS[key].lang, title: FIXED_ITEMS[key].title, schemaVersion: SCHEMA_VERSION },
      });
      const rev = await db.siteContentRevision.create({
        data: {
          contentId: row.id,
          number: 1,
          schemaVersion: SCHEMA_VERSION,
          content: f.content,
          contentHash: contentHash(f.content),
          change: 'SEED',
          noticeVersion: f.revision.noticeVersion,
          dateShown: new Date(f.revision.dateShown),
          dateLabel: f.revision.dateLabel,
          liveValues: legal.valuesFor(f.content, db.settings, f.revision.noticeVersion),
          publishedByEmail: 'seed',
        },
      });
      await db.siteContent.update({ where: { id: row.id }, data: { publishedRevisionId: rev.id } });
    }
  };
  return { db, svc, legal, audits, tags, seedLegal, audit, cache };
}

const WONT_DO = {
  heading: "What it won't do",
  intro: 'StockVirtue is a simulator, and it has limits worth knowing before you start.',
  items: [
    { id: 'no-real-orders', lead: 'It never places a real order.', body: { value: 'Nothing you do in the app reaches an exchange or a broker, and no real money moves.', facts: ['F42'], fallback: null } },
    { id: 'simpler-fills', lead: 'Fills are simpler than on the exchange.', body: { value: 'No orders queue ahead of yours, so big orders fill more easily than for real.', facts: ['F23'], fallback: null } },
    { id: 'no-advice', lead: "It doesn't tell you what to buy.", body: { value: 'Nothing in the app or on this site is investment advice.', facts: [], fallback: null } },
  ],
  moreLabel: 'Why these limits',
};
const edited = (n: number) => ({ ...clone(WONT_DO), intro: `StockVirtue is a simulator, and it has limits worth knowing before you start (${n}).` });

const CONTACT = (collectionNotice: unknown) => ({
  seo: { title: 'Contact', description: 'Write to the StockVirtue team about the app, the website or your account, and get a reply.' },
  head: { title: 'Contact us', summary: 'Questions about the app or the site? Write to us.' },
  form: { collectionNotice },
  aside: {
    title: 'Other ways',
    privacy: { title: 'Privacy requests', text: { value: 'Ask for a copy of your data, or for it to be deleted.', facts: [] }, linkLabel: 'Make a request' },
    mistake: { title: 'Found a mistake?', text: 'Tell us what is wrong and where, and we will fix it.' },
  },
});

/** The first text node of a document that has this text, edited by one word. */
function editOneWord(content: Row): Row {
  const c = clone(content);
  const walk = (n: Row): boolean => {
    if (n.type === 'text' && typeof n.text === 'string' && / the /.test(n.text)) {
      n.text = n.text.replace(/ the /, ' this ');
      return true;
    }
    return (n.content ?? []).some((x: Row) => walk(x));
  };
  if (!walk(c.body)) throw new Error('no word to edit');
  return c;
}

const IST_NOON = new Date('2026-11-05T12:00:00+05:30');

describe('SiteContentService (W7 §2.3, §7.2, §7.3)', () => {
  afterEach(() => jest.useRealTimers());

  describe('permissions (§7.3)', () => {
    it('reads need site.manage, legal.manage or settings.read', async () => {
      const { svc } = setup();
      await expect(svc.list(WRITER)).rejects.toMatchObject({ status: 403 });
      for (const a of [CHIEF, ADMIN, SITE_ONLY, VIEWER]) {
        const r = await svc.list(a);
        expect(r.items.map((i) => i.key)).toEqual(Object.keys(FIXED_ITEMS));
      }
    });

    it('a viewer can read but not save, restore or publish', async () => {
      const { svc } = setup();
      await expect(svc.saveDraft(VIEWER, 'wont-do', { draftVersion: 0, content: WONT_DO }, CLIENT)).rejects.toMatchObject({ status: 403 });
      await expect(svc.publish(VIEWER, 'wont-do', { draftVersion: 0 }, CLIENT)).rejects.toMatchObject({ status: 403 });
      await expect(svc.discard(VIEWER, 'wont-do', { draftVersion: 0 }, CLIENT)).rejects.toMatchObject({ status: 403 });
    });

    it('legal documents need legal.manage; site.manage is not enough', async () => {
      const { svc, seedLegal } = setup();
      await seedLegal();
      const live = (await svc.get(ADMIN, 'terms')).live?.content;
      await expect(svc.saveDraft(SITE_ONLY, 'terms', { draftVersion: 0, content: live as Row }, CLIENT)).rejects.toMatchObject({ status: 403 });
      await expect(svc.saveDraft(ADMIN, 'terms', { draftVersion: 0, content: live as Row }, CLIENT)).resolves.toMatchObject({ draftVersion: 1 });
    });

    it('a legal-locked field needs legal.manage (403 legal_field_locked), the other fields do not', async () => {
      const { svc } = setup();
      const locked = LOCKED_DEFAULTS.contact['form.collectionNotice'];
      await expect(svc.saveDraft(SITE_ONLY, 'contact', { draftVersion: 0, content: CONTACT(locked) }, CLIENT)).resolves.toMatchObject({ draftVersion: 1 });
      const changed = [{ type: 'text', text: 'We keep your message for as long as we like, and we may share it with anyone at all who asks us.' }];
      await expect(svc.saveDraft(SITE_ONLY, 'contact', { draftVersion: 1, content: CONTACT(changed) }, CLIENT)).rejects.toMatchObject({
        status: 403,
        response: { code: 'legal_field_locked', path: 'form.collectionNotice' },
      });
      await expect(svc.saveDraft(ADMIN, 'contact', { draftVersion: 1, content: CONTACT(changed) }, CLIENT)).resolves.toMatchObject({ draftVersion: 2 });
    });
  });

  describe('drafts and publishing', () => {
    it('saves a first draft at draftVersion 0, refuses a stale one with 409, audits explicit saves only', async () => {
      const { svc, audits } = setup();
      await expect(svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 0, content: WONT_DO }, CLIENT)).resolves.toMatchObject({ draftVersion: 1 });
      await expect(svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 0, content: WONT_DO }, CLIENT)).rejects.toMatchObject({
        status: 409,
        response: { code: 'stale_draft' },
      });
      await svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 1, content: edited(1), autosave: true }, CLIENT);
      expect(audits.filter((a) => a.action === 'site.content.draft')).toHaveLength(1);
      expect(audits[0]).toMatchObject({ entityType: 'SiteContent', after: { draftVersion: 1, hash: contentHash(WONT_DO) }, meta: { key: 'wont-do' } });
    });

    it('refuses invalid content with field errors', async () => {
      const { svc } = setup();
      await expect(svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 0, content: { ...WONT_DO, heading: '' } }, CLIENT)).rejects.toMatchObject({
        status: 400,
        response: { code: 'invalid_content', errors: [{ path: 'heading' }] },
      });
    });

    it('publishes revision N+1 with its hash, clears the draft, sends the item tag, audits', async () => {
      const { svc, db, tags, audits } = setup();
      await expect(svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 0 }, CLIENT)).rejects.toMatchObject({ response: { code: 'nothing_to_publish' } });
      await svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 0, content: WONT_DO }, CLIENT);
      await expect(svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 0 }, CLIENT)).rejects.toMatchObject({ status: 409, response: { code: 'stale_draft' } });
      // the first publish of a built-in page: revision 1
      const r1 = await svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 1, summary: 'First version' }, CLIENT);
      expect(r1.revision).toMatchObject({ number: 1, change: 'EDIT', contentHash: contentHash(WONT_DO) });
      const row = db.content.find((r) => r.key === 'wont-do') as Row;
      expect(row).toMatchObject({ status: 'LIVE', draft: null, draftVersion: 2, publishedRevisionId: r1.revision.id });
      expect(tags).toEqual([['content:wont-do']]);
      expect(audits.find((a) => a.action === 'site.content.publish')).toMatchObject({ meta: { key: 'wont-do', number: 1, summary: 'First version' } });
      // no draft, or a draft equal to the live text: nothing to publish
      await expect(svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 2 }, CLIENT)).rejects.toMatchObject({ response: { code: 'nothing_to_publish' } });
      await svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 2, content: WONT_DO }, CLIENT);
      await expect(svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 3 }, CLIENT)).rejects.toMatchObject({ response: { code: 'nothing_to_publish' } });
      await svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 3, content: edited(2) }, CLIENT);
      const r2 = await svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 4 }, CLIENT);
      expect(r2.revision).toMatchObject({ number: 2, contentHash: contentHash(edited(2)) });
      const revs = await svc.revisions(VIEWER, 'wont-do');
      expect(revs.items.map((i) => [i.number, i.live])).toEqual([[2, true], [1, false]]);
    });

    it('a stale discard (an old draftVersion) keeps the newer draft; a current one clears it', async () => {
      const { svc, db, audits } = setup();
      await svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 0, content: WONT_DO }, CLIENT);
      await svc.saveDraft(ADMIN, 'wont-do', { draftVersion: 1, content: edited(3) }, CLIENT);
      await expect(svc.discard(SITE_ONLY, 'wont-do', { draftVersion: 1 }, CLIENT)).rejects.toMatchObject({ status: 409, response: { code: 'stale_draft' } });
      expect(db.content[0].draft).toEqual(edited(3));
      await expect(svc.discard(SITE_ONLY, 'wont-do', { draftVersion: 2 }, CLIENT)).resolves.toEqual({ draftVersion: 3 });
      expect(db.content[0].draft).toBeNull();
      expect(audits.some((a) => a.action === 'site.content.discard')).toBe(true);
    });

    it('restore copies a revision into the draft (draftRestoredFromId); the next revision carries restoredFromId', async () => {
      const { svc, db, audits } = setup();
      await svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 0, content: WONT_DO }, CLIENT);
      const r1 = await svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 1 }, CLIENT);
      await svc.saveDraft(SITE_ONLY, 'wont-do', { draftVersion: 2, content: edited(4) }, CLIENT);
      await svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 3 }, CLIENT);
      await expect(svc.restore(VIEWER, 'wont-do', r1.revision.id, { draftVersion: 4 }, CLIENT)).rejects.toMatchObject({ status: 403 });
      await expect(svc.restore(SITE_ONLY, 'wont-do', r1.revision.id, { draftVersion: 3 }, CLIENT)).rejects.toMatchObject({ status: 409 });
      await expect(svc.restore(SITE_ONLY, 'wont-do', r1.revision.id, { draftVersion: 4 }, CLIENT)).resolves.toEqual({ draftVersion: 5 });
      expect(db.content[0]).toMatchObject({ draft: WONT_DO, draftRestoredFromId: r1.revision.id });
      expect((await svc.get(VIEWER, 'wont-do')).item.restoredFromId).toBe(r1.revision.id);
      const r3 = await svc.publish(SITE_ONLY, 'wont-do', { draftVersion: 5 }, CLIENT);
      expect(r3.revision).toMatchObject({ number: 3, restoredFromId: r1.revision.id });
      expect(db.content[0].draftRestoredFromId).toBeNull();
      expect(audits.find((a) => a.action === 'site.content.restore')).toMatchObject({ meta: { key: 'wont-do', number: 1 } });
    });

    it('the menus send site-chrome', async () => {
      const { svc, tags } = setup();
      const menus = {
        primary: [
          { id: 'news', label: 'News', target: { type: 'path', path: '/news' } },
          { id: 'markets', label: 'Markets', target: { type: 'path', path: '/news/markets' } },
          { id: 'about', label: 'About', target: { type: 'path', path: '/about' } },
        ],
        drawerMore: [],
        drawerLegal: [{ id: 'privacy', label: 'Privacy', target: { type: 'path', path: '/privacy' } }],
        footer: {
          columns: (['news', 'app', 'company', 'legal'] as const).map((key) => ({
            key,
            title: key === 'legal' ? 'Legal' : key[0].toUpperCase() + key.slice(1),
            links:
              key === 'legal'
                ? [
                    { id: 'privacy', label: 'Privacy notice', target: { type: 'path', path: '/privacy' } },
                    { id: 'terms', label: 'Terms', target: { type: 'path', path: '/terms' } },
                  ]
                : [{ id: `${key}-home`, label: 'Home page', target: { type: 'path', path: '/' } }],
          })),
          ...LOCKED_DEFAULTS.chrome,
          companyTail: 'Made in India',
        },
        notFound: { title: 'We can’t find that page', line: 'The address may be mistyped, or the page may have moved.' },
      };
      const footer = menus.footer as Row;
      for (const k of ['legalLine', 'newsLine', 'notBrokerLine']) footer[k] = (LOCKED_DEFAULTS.chrome as Row)[`footer.${k}`];
      delete footer['footer.legalLine'];
      delete footer['footer.newsLine'];
      delete footer['footer.notBrokerLine'];
      await svc.saveDraft(SITE_ONLY, 'chrome', { draftVersion: 0, content: menus }, CLIENT);
      await svc.publish(SITE_ONLY, 'chrome', { draftVersion: 1 }, CLIENT);
      expect(tags).toEqual([['site-chrome']]);
      // the footer's legal lines are legal-locked
      const changed = clone(menus) as Row;
      changed.footer.notBrokerLine = 'StockVirtue is a broker.';
      await expect(svc.saveDraft(SITE_ONLY, 'chrome', { draftVersion: 2, content: changed }, CLIENT)).rejects.toMatchObject({
        response: { code: 'legal_field_locked' },
      });
    });
  });

  describe('legal documents (§4)', () => {
    it.each(['terms', 'disclaimer', 'privacy-requests'] as const)(
      '%s: a draft equal to the seed is refused only with nothing_to_publish; a one-word edit publishes as revision 2',
      async (key) => {
        jest.useFakeTimers({ now: IST_NOON, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        const { svc, tags, audits, seedLegal } = setup();
        await seedLegal();
        const seed = seedFile(key);
        await svc.saveDraft(ADMIN, key, { draftVersion: 0, content: seed.content }, CLIENT);
        await expect(svc.publish(ADMIN, key, { draftVersion: 1, summary: 'No change' }, CLIENT)).rejects.toMatchObject({
          status: 400,
          response: { code: 'nothing_to_publish' },
        });
        await svc.saveDraft(ADMIN, key, { draftVersion: 1, content: editOneWord(seed.content) }, CLIENT);
        // a legal publish says what changed
        await expect(svc.publish(ADMIN, key, { draftVersion: 2 }, CLIENT)).rejects.toMatchObject({ response: { code: 'invalid_content' } });
        const r = await svc.publish(ADMIN, key, { draftVersion: 2, summary: 'One word' }, CLIENT);
        expect(r.revision).toMatchObject({ number: 2, change: 'EDIT', dateLabel: null, summary: 'One word' });
        expect(new Date(r.revision.dateShown).getTime()).toBe(IST_NOON.getTime());
        expect(r.revision.liveValues).toEqual(seedLiveValues(key));
        expect(tags).toEqual([[`content:${key}`]]);
        expect(audits.find((a) => a.action === 'site.legal.publish')).toMatchObject({ meta: { key, number: 2, keepDate: false, change: 'EDIT' } });
      },
    );

    it.each(['privacy', 'privacy-hi'] as const)('%s: the seed saves as a draft; publishing goes through the privacy notice flow', async (key) => {
      const { svc, seedLegal } = setup();
      await seedLegal();
      await svc.saveDraft(ADMIN, key, { draftVersion: 0, content: editOneWord(seedFile(key).content) }, CLIENT);
      await expect(svc.publish(CHIEF, key, { draftVersion: 1, summary: 'x' }, CLIENT)).rejects.toMatchObject({
        status: 400,
        response: { code: 'privacy_notice_flow' },
      });
    });

    it('keep-date copies the previous date; without it the date moves to today', async () => {
      jest.useFakeTimers({ now: IST_NOON, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      const { svc, seedLegal } = setup();
      await seedLegal();
      const seed = seedFile('disclaimer');
      await svc.saveDraft(ADMIN, 'disclaimer', { draftVersion: 0, content: editOneWord(seed.content) }, CLIENT);
      const kept = await svc.publish(ADMIN, 'disclaimer', { draftVersion: 1, summary: 'Typo', keepDate: true }, CLIENT);
      expect(kept.revision).toMatchObject({ dateLabel: seed.revision.dateLabel });
      expect(new Date(kept.revision.dateShown).toISOString()).toBe(new Date(seed.revision.dateShown).toISOString());
    });

    it('refuses a publish that drops a hook (terms without the /privacy link) with missing_hook', async () => {
      const { svc, seedLegal } = setup();
      await seedLegal();
      const c = clone(seedFile('terms').content);
      const strip = (n: Row) => {
        if (n.marks) n.marks = n.marks.filter((m: Row) => !(m.type === 'link' && m.attrs?.href === '/privacy'));
        (n.content ?? []).forEach(strip);
      };
      strip(c.body);
      await svc.saveDraft(ADMIN, 'terms', { draftVersion: 0, content: c }, CLIENT);
      await expect(svc.publish(ADMIN, 'terms', { draftVersion: 1, summary: 'x' }, CLIENT)).rejects.toMatchObject({
        status: 400,
        response: { code: 'missing_hook' },
      });
    });

    describe('terms changes that matter to users (§4.5, W7 decision 5)', () => {
      const prepare = async () => {
        jest.useFakeTimers({ now: IST_NOON, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        const s = setup();
        await s.seedLegal();
        await s.svc.saveDraft(ADMIN, 'terms', { draftVersion: 0, content: editOneWord(seedFile('terms').content) }, CLIENT);
        return s;
      };
      const pub = (svc: SiteContentService, extra: Row) =>
        svc.publish(ADMIN, 'terms', { draftVersion: 1, summary: 'Fees', mattersToUsers: true, ...extra }, CLIENT);

      it('TERMS_MIN_NOTICE_DAYS is 0', () => {
        expect(TERMS_MIN_NOTICE_DAYS).toBe(0);
      });

      it('needs the announcement (400 announcement_required)', async () => {
        const { svc } = await prepare();
        await expect(pub(svc, {})).rejects.toMatchObject({ status: 400, response: { code: 'announcement_required' } });
        await expect(pub(svc, { announcedAt: '2026-11-05' })).rejects.toMatchObject({ response: { code: 'announcement_required' } });
      });

      it('refuses a date after today in India (00:15 IST tomorrow is still today in UTC)', async () => {
        const { svc } = await prepare();
        await expect(pub(svc, { announcedAt: '2026-11-06', announcedVia: 'app' })).rejects.toMatchObject({
          status: 400,
          response: { code: 'announcement_in_future' },
        });
        await expect(pub(svc, { announcedAt: '2026-11-06T00:15:00+05:30', announcedVia: 'email' })).rejects.toMatchObject({
          response: { code: 'announcement_in_future' },
        });
      });

      it('an announcement of today publishes as MATERIAL, moving the date even with keep-date', async () => {
        const { svc, audits } = await prepare();
        const r = await pub(svc, { announcedAt: '2026-11-05', announcedVia: 'app+email', keepDate: true });
        expect(r.revision).toMatchObject({ number: 2, change: 'MATERIAL', announcedVia: 'app+email', dateLabel: null });
        expect(new Date(r.revision.dateShown).getTime()).toBe(IST_NOON.getTime());
        expect(audits.find((a) => a.action === 'site.legal.publish')).toMatchObject({ meta: { change: 'MATERIAL', keepDate: false } });
      });

      it('with a 7-day minimum: yesterday is too recent, eight days ago passes, tomorrow is in the future', () => {
        const now = IST_NOON;
        const day = (d: string) => new Date(`${d}T10:00:00+05:30`);
        expect(announcementProblem(day('2026-11-04'), now, 7)?.code).toBe('announcement_too_recent');
        expect(announcementProblem(day('2026-11-05'), now, 7)?.code).toBe('announcement_too_recent');
        expect(announcementProblem(day('2026-10-28'), now, 7)).toBeNull();
        expect(announcementProblem(day('2026-10-29'), now, 7)).toBeNull();
        expect(announcementProblem(day('2026-11-06'), now, 7)?.code).toBe('announcement_in_future');
        expect(announcementProblem(day('2026-11-06'), now, 0)?.code).toBe('announcement_in_future');
        expect(announcementProblem(day('2026-11-05'), now, 0)).toBeNull();
      });
    });
  });

  describe('the Settings record (§4.2)', () => {
    const changeSettings = async (s: ReturnType<typeof setup>, patch: (c: Row) => void) => {
      const config = clone(s.db.settings.config);
      patch(config);
      s.db.settings = { ...s.db.settings, config };
      return s.legal.recordSettingsChange(s.db as never, { contactEmail: '', config }, { staffId: 'staff-chief', userId: 'user-chief', email: 'chief@sv.test' });
    };

    it('changing the officer appends one SETTINGS revision to each document that shows it, same text, new values', async () => {
      const s = setup();
      await s.seedLegal();
      const before = new Map(s.db.revisions.map((r) => [r.contentId, clone(r)]));
      const keys = await changeSettings(s, (c) => (c.privacy.officerName = 'Anita Rao'));
      expect(keys).toEqual(['privacy', 'privacy-hi', 'privacy-requests', 'terms']);
      for (const key of keys) {
        const row = s.db.content.find((r) => r.key === key) as Row;
        const rev = s.db.revisions.find((r) => r.id === row.publishedRevisionId) as Row;
        const prev = before.get(row.id) as Row;
        expect(rev).toMatchObject({
          number: 2,
          change: 'SETTINGS',
          contentHash: prev.contentHash,
          noticeVersion: prev.noticeVersion,
          dateLabel: prev.dateLabel,
          summary: 'Settings changed: grievance officer',
          publishedByEmail: 'chief@sv.test',
        });
        expect(rev.content).toEqual(prev.content);
        expect(new Date(rev.dateShown).getTime()).toBe(new Date(prev.dateShown).getTime());
        expect(rev.liveValues['officer.name']).toBe('Anita Rao');
      }
      expect(s.audits.filter((a) => a.action === 'site.legal.settings').map((a) => a.meta.key)).toEqual(keys);
      // item locks taken in key order
      expect(s.db.raw.filter((r) => r.includes('pg_advisory_xact_lock')).map((r) => JSON.parse(r.slice(r.indexOf('['))) [0])).toEqual(
        ['disclaimer', 'privacy', 'privacy-hi', 'privacy-requests', 'terms'].map((k) => `site-content:${k}`),
      );
    });

    it('changing a value no document shows (the theme colour) appends none', async () => {
      const s = setup();
      await s.seedLegal();
      const keys = await changeSettings(s, (c) => (c.branding = { themeColor: '#123456' }));
      expect(keys).toEqual([]);
      expect(s.db.revisions.every((r) => r.number === 1)).toBe(true);
    });

    it('switching on Clarity appends one to privacy only (services in use)', async () => {
      const s = setup();
      await s.seedLegal();
      const keys = await changeSettings(s, (c) => (c.analytics.clarityId = 'abcdef1234'));
      expect(keys).toEqual(['privacy']);
      const row = s.db.content.find((r) => r.key === 'privacy') as Row;
      const rev = s.db.revisions.find((r) => r.id === row.publishedRevisionId) as Row;
      expect(rev.summary).toBe('Settings changed: services in use');
      expect(rev.liveValues['cookies.servicesInUse']).toBe('Google Analytics, Microsoft Clarity, Google AdSense');
    });
  });

  describe('Settings saves refresh the documents they changed (§4.2, §7.5)', () => {
    const siteService = (s: ReturnType<typeof setup>) =>
      new SiteService(
        s.db as never,
        {} as never,
        s.audit as never,
        { get: () => ({ adminKey: '', contactTo: '', revalidateUrl: '', publicUrl: '' }) } as never,
        {} as never,
        s.legal,
        new CookieConsentService(s.db as never, s.audit as never),
        s.cache as never,
      );

    it('an officer change sends content:<key> for each document that got a SETTINGS revision; the row is locked first', async () => {
      const s = setup();
      await s.seedLegal();
      s.db.raw = [];
      const privacy = { ...SETTINGS_CONFIG.privacy, officerName: 'Anita Rao' };
      await siteService(s).updateConfig(CHIEF, 'privacy', privacy as never, CLIENT);
      expect(s.tags).toEqual([['content:privacy', 'content:privacy-hi', 'content:privacy-requests', 'content:terms']]);
      expect(s.db.raw[0]).toContain('FOR UPDATE');
      expect(s.audits.find((a) => a.action === 'site.config.privacy')).toMatchObject({ before: { officerName: 'Ravi Menon' }, after: { officerName: 'Anita Rao' } });
    });

    it('the theme colour sends nothing; the contact email sends the documents that show it', async () => {
      const s = setup();
      await s.seedLegal();
      await siteService(s).updateConfig(CHIEF, 'branding', { logoMediaId: null, faviconMediaId: null, shareImageMediaId: null, themeColor: '#123456' } as never, CLIENT);
      expect(s.tags).toEqual([]);
      s.db.settings = { ...s.db.settings, siteTitle: '', siteDescription: '', playStoreUrl: '', social: {}, headCode: '', bodyStartCode: '', bodyEndCode: '' };
      await siteService(s).updateByStaff(CHIEF, { contactEmail: 'hello@stockvirtue.test' } as never, CLIENT);
      const usesContact = LEGAL_KEYS.filter((k) => 'contact.email' in seedLiveValues(k)).map((k) => `content:${k}`);
      expect(s.tags).toEqual(usesContact.length ? [usesContact.sort()] : []);
    });
  });

  describe('the boot seeder (§2.4, §2.5)', () => {
    const seeder = (s: ReturnType<typeof setup>) =>
      new SiteContentSeeder(s.db as never, s.legal, new CookieConsentService(s.db as never, s.audit as never), s.cache as never);

    it('skips, without failing the boot, when the W7 tables are missing', async () => {
      const s = setup();
      s.db.tablesMissing = true;
      await expect(seeder(s).run()).resolves.toMatchObject({ skipped: 'migration', created: [] });
      await expect(seeder(s).onApplicationBootstrap()).resolves.toBeUndefined();
      expect(s.db.content).toEqual([]);
    });

    it('writes the five legal documents as revision 1 (the seed JSON, validated), the 2026-11 version and cookie choice version 1, once', async () => {
      const s = setup();
      const r = await seeder(s).run();
      expect(r).toMatchObject({ created: [...LEGAL_KEYS], cookieVersion: true, settings: [] });
      for (const key of LEGAL_KEYS) {
        const f = seedFile(key);
        const row = s.db.content.find((x) => x.key === key) as Row;
        const rev = s.db.revisions.find((x) => x.id === row.publishedRevisionId) as Row;
        expect(row).toMatchObject({ kind: 'LEGAL', status: 'LIVE', lang: FIXED_ITEMS[key].lang });
        expect(rev).toMatchObject({ number: 1, change: 'SEED', noticeVersion: f.revision.noticeVersion, dateLabel: f.revision.dateLabel, contentHash: contentHash(f.content), publishedByEmail: 'seed' });
        expect(rev.content).toEqual(f.content);
        expect(new Date(rev.dateShown).toISOString()).toBe(new Date(f.revision.dateShown).toISOString());
        expect(rev.liveValues).toEqual(seedLiveValues(key));
      }
      expect(s.db.noticeVersions.map((v) => v.id)).toEqual(['2026-11']);
      expect(s.db.cookieVersions).toEqual([expect.objectContaining({ version: 1, reason: 'seed', services: { analytics: ['Google Analytics'], advertising: ['Google AdSense'] } })]);
      expect(s.tags).toEqual([LEGAL_KEYS.map((k) => `content:${k}`)]);
      const again = await seeder(s).run();
      expect(again).toMatchObject({ created: [], cookieVersion: false, settings: [] });
      expect(s.db.revisions).toHaveLength(5);
    });

    it('records at boot a settings change made while the API was down', async () => {
      const s = setup();
      await seeder(s).run();
      s.db.settings = { ...s.db.settings, config: { ...clone(SETTINGS_CONFIG), privacy: { ...SETTINGS_CONFIG.privacy, responseDays: 15 } } };
      const r = await seeder(s).run();
      expect(r.created).toEqual([]);
      expect(r.settings).toEqual(LEGAL_KEYS.filter((k) => 'privacy.responseDays' in seedLiveValues(k)).sort());
      expect(r.settings.length).toBeGreaterThan(0);
    });
  });

  describe('custom pages (§3.12)', () => {
    const PAGE = (title: string) => ({
      title,
      intro: '',
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We refund nothing: the app is free.' }] }] },
      seo: { title: '', description: '', noindex: false },
      showUpdated: true,
    });
    const livePage = async (s: ReturnType<typeof setup>, slug: string) => {
      const { key } = await s.svc.createPage(SITE_ONLY, { slug, title: 'Refund policy' }, CLIENT);
      await s.svc.saveDraft(SITE_ONLY, key, { draftVersion: 1, content: PAGE('Refund policy') }, CLIENT);
      await s.svc.publish(SITE_ONLY, key, { draftVersion: 2 }, CLIENT);
      return key;
    };

    it('creates a DRAFT page; refuses reserved, malformed and taken slugs', async () => {
      const s = setup();
      await expect(s.svc.createPage(VIEWER, { slug: 'refund-policy', title: 'Refund policy' }, CLIENT)).rejects.toMatchObject({ status: 403 });
      const { key } = await s.svc.createPage(SITE_ONLY, { slug: 'refund-policy', title: 'Refund policy' }, CLIENT);
      expect(s.db.content.find((r) => r.key === key)).toMatchObject({ kind: 'CUSTOM', status: 'DRAFT', slug: 'refund-policy', draftVersion: 1 });
      expect(s.audits.find((a) => a.action === 'site.page.create')).toMatchObject({ entityId: key });
      for (const slug of ['news', 'admin', 'privacy', 'api', 'preview']) {
        await expect(s.svc.createPage(SITE_ONLY, { slug, title: 'A page' }, CLIENT)).rejects.toMatchObject({ response: { code: 'slug_reserved' } });
      }
      for (const slug of ['Refund', 'two words', 'a', '-x', 'x-']) {
        await expect(s.svc.createPage(SITE_ONLY, { slug, title: 'A page' }, CLIENT)).rejects.toMatchObject({ response: { code: 'invalid_content' } });
      }
      await expect(s.svc.createPage(SITE_ONLY, { slug: 'refund-policy', title: 'Another' }, CLIENT)).rejects.toMatchObject({
        status: 409,
        response: { code: 'slug_taken' },
      });
    });

    it('publishes with custom:<slug> and site-pages; a slug change keeps the old slug for redirects and refreshes both', async () => {
      const s = setup();
      const key = await livePage(s, 'refund-policy');
      expect(s.tags).toEqual([['custom:refund-policy', 'site-pages']]);
      const row = s.db.content.find((r) => r.key === key) as Row;
      await s.svc.updatePage(SITE_ONLY, key, { draftVersion: row.draftVersion, slug: 'refunds' }, CLIENT);
      expect(s.db.content.find((r) => r.key === key)).toMatchObject({ slug: 'refunds', previousSlugs: ['refund-policy'] });
      expect(s.tags[1].sort()).toEqual(['custom:refund-policy', 'custom:refunds', 'site-pages']);
      // the old slug stays taken
      await expect(s.svc.createPage(SITE_ONLY, { slug: 'refund-policy', title: 'Another' }, CLIENT)).rejects.toMatchObject({ response: { code: 'slug_taken' } });
      expect(s.audits.find((a) => a.action === 'site.page.update')).toMatchObject({ before: { slug: 'refund-policy' }, after: { slug: 'refunds' } });
    });

    it('a page the published menus link to cannot be unpublished or archived (409 page_in_menu); archiving frees the slug', async () => {
      const s = setup();
      const key = await livePage(s, 'refund-policy');
      // published menus that link the page (only the links matter here)
      const chrome = await s.db.siteContent.create({ data: { key: 'chrome', kind: 'CHROME', status: 'LIVE', lang: 'en', title: 'Menus & footer' } });
      const rev = await s.db.siteContentRevision.create({
        data: {
          contentId: chrome.id,
          number: 1,
          content: { drawerMore: [{ id: 'refunds', label: 'Refund policy', target: { type: 'page', pageId: key } }] },
          contentHash: 'x',
          change: 'EDIT',
        },
      });
      await s.db.siteContent.update({ where: { id: chrome.id }, data: { publishedRevisionId: rev.id } });
      await expect(s.svc.hidePage(SITE_ONLY, key, 'HIDDEN', CLIENT)).rejects.toMatchObject({ status: 409, response: { code: 'page_in_menu' } });
      await expect(s.svc.hidePage(SITE_ONLY, key, 'ARCHIVED', CLIENT)).rejects.toMatchObject({ status: 409, response: { code: 'page_in_menu' } });
      // the menus drop the link
      await s.db.siteContentRevision.create({ data: { contentId: chrome.id, number: 2, content: { drawerMore: [] }, contentHash: 'y', change: 'EDIT' } });
      const rev2 = s.db.revisions.find((r) => r.number === 2 && r.contentId === chrome.id) as Row;
      await s.db.siteContent.update({ where: { id: chrome.id }, data: { publishedRevisionId: rev2.id } });
      const hidden = await s.svc.hidePage(SITE_ONLY, key, 'HIDDEN', CLIENT);
      expect(hidden.item.status).toBe('HIDDEN');
      const archived = await s.svc.hidePage(SITE_ONLY, key, 'ARCHIVED', CLIENT);
      expect(archived.item).toMatchObject({ status: 'ARCHIVED', slug: null });
      await expect(s.svc.createPage(SITE_ONLY, { slug: 'refund-policy', title: 'Refund policy' }, CLIENT)).resolves.toHaveProperty('key');
      expect(s.audits.filter((a) => a.action.startsWith('site.page.')).map((a) => a.action)).toEqual([
        'site.page.create',
        'site.page.unpublish',
        'site.page.archive',
        'site.page.create',
      ]);
    });
  });
});

/** The live values a seed records at revision 1 (the settings above). */
function seedLiveValues(key: LegalKey) {
  const s = setup();
  const f = seedFile(key);
  return s.legal.valuesFor(f.content, { contactEmail: '', config: SETTINGS_CONFIG }, f.revision.noticeVersion);
}
