// LOCAL TEST FILE (W7 M7.2, addendum §5.13, §10.1 "cookie-consent.service.spec.ts"):
// run it, never stage it. The material-publish and consent-log cases are M7.3's.
import type { StaffPrincipal } from '../staff/staff-request';
import { SiteService } from '../site/site.service';
import { CookieConsentService } from './cookie-consent.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
const clone = <T>(v: T): T => structuredClone(v);

const CONFIG = {
  analytics: { ga4Id: 'G-TEST12345', gtmId: '', metaPixelId: '', clarityId: '' },
  ads: { adsenseClient: 'ca-pub-0000000000000000', autoAds: true, adsTxt: '', withoutConsent: 'non_personalised' },
};

/** The calls the cookie versions and the two settings writers make, in memory, in order. */
class FakeDb {
  versions: Row[] = [];
  settings: Row | null = { id: 'singleton', siteTitle: '', siteDescription: '', contactEmail: '', playStoreUrl: '', social: {}, headCode: '', bodyStartCode: '', bodyEndCode: '', config: clone(CONFIG), updatedAt: new Date() };
  calls: string[] = [];
  tableMissing = false;
  $transaction = async (fn: (tx: FakeDb) => Promise<unknown>) => {
    this.calls.push('BEGIN');
    const r = await fn(this);
    this.calls.push('COMMIT');
    return r;
  };
  $executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?');
    this.calls.push(sql.includes('FOR UPDATE') ? 'lock:settings-row' : `lock:${String(values[0] ?? sql.match(/'([^']+)'/)?.[1])}`);
    return 1;
  };
  $queryRaw = async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    if (sql.includes('to_regclass')) return [{ ok: !this.tableMissing }];
    return [];
  };
  private missing() {
    return Object.assign(new Error('The table `public.cookie_consent_versions` does not exist'), { code: 'P2021' });
  }
  cookieConsentVersion = {
    findFirst: async ({ orderBy }: Row = {}) => {
      if (this.tableMissing) throw this.missing();
      const sorted = [...this.versions].sort((a, b) => (orderBy?.version === 'desc' ? b.version - a.version : a.version - b.version));
      return clone(sorted[0] ?? null);
    },
    create: async ({ data }: Row) => {
      if (this.versions.some((v) => v.version === data.version)) throw Object.assign(new Error('unique'), { code: 'P2002' });
      const row = { createdAt: new Date(), noticeVersion: null, createdById: null, ...clone(data) };
      this.versions.push(row);
      this.calls.push(`version:${data.version}:${data.reason}`);
      return clone(row);
    },
  };
  siteSetting = {
    findUnique: async () => clone(this.settings),
    upsert: async ({ create, update }: Row) => {
      this.calls.push('write:settings');
      this.settings = this.settings ? { ...this.settings, ...clone(update) } : clone(create);
      return clone(this.settings);
    },
  };
  mediaAsset = { findMany: async () => [], count: async () => 0 };
}

const CHIEF: StaffPrincipal = {
  sessionId: 's',
  staffId: 'staff-chief',
  userId: 'user-chief',
  email: 'chief@sv.test',
  displayName: 'Chief',
  roles: ['SUPER_ADMIN'],
  permissions: new Set(),
  ip: null,
  userAgent: null,
};

function setup() {
  const db = new FakeDb();
  const audits: Row[] = [];
  const audit = { record: async (e: Row) => void audits.push(e) };
  const cookies = new CookieConsentService(db as never, audit as never);
  const legal = { recordSettingsChange: async () => (db.calls.push('legal:record'), []) };
  const cache = { invalidate: async () => undefined };
  const config = { get: () => ({ adminKey: '', contactTo: '', revalidateUrl: '', publicUrl: '' }) };
  const site = new SiteService(db as never, {} as never, audit as never, config as never, {} as never, legal as never, cookies, cache as never);
  const analytics = (patch: Partial<(typeof CONFIG)['analytics']>) =>
    site.updateConfig(CHIEF, 'analytics', { ...((db.settings as Row).config.analytics as Row), ...patch } as never, {} as never);
  const ads = (patch: Partial<(typeof CONFIG)['ads']>) =>
    site.updateConfig(CHIEF, 'ads', { ...((db.settings as Row).config.ads as Row), ...patch } as never, {} as never);
  return { db, audits, cookies, site, analytics, ads };
}

describe('cookie choice versions (W7 decision 4, §5.13)', () => {
  it('the seeder creates version 1 with the services in use, once', async () => {
    const { db, cookies } = setup();
    expect(await cookies.seed(db as never, CONFIG)).toBe(true);
    expect(await cookies.seed(db as never, { ...CONFIG, analytics: { ...CONFIG.analytics, clarityId: 'abcdef1234' } })).toBe(false);
    expect(db.versions).toEqual([
      expect.objectContaining({ version: 1, reason: 'seed', services: { analytics: ['Google Analytics'], advertising: ['Google AdSense'] } }),
    ]);
  });

  it('a Settings save switching on Clarity starts version 2 (reason settings), in the save’s transaction, after the row lock and the legal record', async () => {
    const { db, cookies, analytics, audits } = setup();
    await cookies.seed(db as never, CONFIG);
    db.calls = [];
    await analytics({ clarityId: 'abcdef1234' });
    expect(db.versions.map((v) => [v.version, v.reason])).toEqual([[1, 'seed'], [2, 'settings']]);
    expect(db.versions[1].services).toEqual({ analytics: ['Google Analytics', 'Microsoft Clarity'], advertising: ['Google AdSense'] });
    const tx = db.calls.slice(db.calls.indexOf('BEGIN') + 1, db.calls.indexOf('COMMIT'));
    expect(tx[0]).toBe('lock:settings-row');
    expect(tx.indexOf('write:settings')).toBeLessThan(tx.indexOf('legal:record'));
    expect(tx.indexOf('legal:record')).toBeLessThan(tx.indexOf('lock:cookie-consent'));
    expect(tx.indexOf('lock:cookie-consent')).toBeLessThan(tx.indexOf('version:2:settings'));
    expect(audits.find((a) => a.action === 'privacy.cookies.version')).toMatchObject({ meta: { version: 2, reason: 'settings' } });
  });

  it('switching a service off starts none; switching it back on starts a new one, although an older version lists it', async () => {
    const { db, cookies, analytics } = setup();
    await cookies.seed(db as never, CONFIG);
    await analytics({ clarityId: 'abcdef1234' });
    await analytics({ clarityId: '' });
    expect(db.versions).toHaveLength(2);
    await analytics({ clarityId: 'abcdef1234' });
    expect(db.versions.map((v) => v.version)).toEqual([1, 2, 3]);
  });

  it('a save that leaves the services as they were starts none (another GA4 id, or Clarity already on)', async () => {
    const { db, cookies, analytics } = setup();
    await cookies.seed(db as never, CONFIG);
    await analytics({ ga4Id: 'G-OTHER9876' });
    expect(db.versions).toHaveLength(1);
    await analytics({ clarityId: 'abcdef1234' });
    // a second save that also switches Clarity on, queued behind the first: it sees Clarity on already
    await analytics({ clarityId: 'abcdef1234', ga4Id: 'G-TEST12345' });
    expect(db.versions).toHaveLength(2);
  });

  it('the first service of a purpose that had none is a switch-on too (Meta Pixel)', async () => {
    const { db, cookies, ads, analytics } = setup();
    await cookies.seed(db as never, CONFIG);
    await ads({ adsenseClient: '', autoAds: false });
    expect(db.versions).toHaveLength(1);
    await analytics({ metaPixelId: '1234567890' });
    expect(db.versions.map((v) => [v.version, v.services.advertising])).toEqual([
      [1, ['Google AdSense']],
      [2, ['Meta Pixel']],
    ]);
  });

  it('startVersion appends newest + 1 with its reason and notice version (the material publish uses it, M7.3)', async () => {
    const { db, cookies } = setup();
    await cookies.seed(db as never, CONFIG);
    const v = await cookies.startVersion(db as never, 'notice', { analytics: [], advertising: [] }, '2027-03', { userId: 'u', email: 'chief@sv.test' });
    expect(v).toBe(2);
    expect(db.versions[1]).toMatchObject({ version: 2, reason: 'notice', noticeVersion: '2027-03' });
  });

  describe('the version in the settings payload', () => {
    it('is the newest row', async () => {
      const { db, cookies, site, analytics } = setup();
      await cookies.seed(db as never, CONFIG);
      await analytics({ clarityId: 'abcdef1234' });
      expect((await site.get()).cookieConsent).toEqual({ version: 2 });
    });
    it('is 1 when there is no row yet', async () => {
      const { site } = setup();
      expect((await site.get()).cookieConsent).toEqual({ version: 1 });
    });
    it('is 1 when the table is missing (the W7 migration not applied), and a Settings save still commits', async () => {
      const { db, site, analytics } = setup();
      db.tableMissing = true;
      expect((await site.get()).cookieConsent).toEqual({ version: 1 });
      await analytics({ clarityId: 'abcdef1234' });
      expect((db.settings as Row).config.analytics.clarityId).toBe('abcdef1234');
      expect(db.versions).toEqual([]);
    });
  });
});
