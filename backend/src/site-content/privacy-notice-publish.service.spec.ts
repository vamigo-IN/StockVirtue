import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { ConsentService } from '../privacy/consent.service';
import { NOTICE_GEN_KEY, PrivacyNoticeService } from '../privacy/privacy-notice.service';
import { ADMIN, CHIEF, clone, CLIENT, FakeRedisBus, fakeConfig, MemoryDb, type Row, staffActor, VIEWER } from '../privacy/w7-fakes.testspec';
import { contentHash } from './canonical';
import { CookieConsentService } from './cookie-consent.service';
import { LegalRecordService } from './legal-record.service';
import { PrivacyNoticePublishService } from './privacy-notice-publish.service';
import { FIXED_ITEMS } from './registry';
import { SCHEMA_VERSION } from './schemas';
import { SiteContentService } from './site-content.service';
import { blockWordDiff, wordDiff } from './small-fix';

// W7 decisions 1, 3, 4; addendum §5.1–§5.3, §5.13, §10.1
// (site-content.service.spec.ts privacy cases, cookie-consent.service.spec.ts notice cases).
Logger.overrideLogger(false);

const SETTINGS_CONFIG = {
  analytics: { ga4Id: 'G-TEST12345', gtmId: '', metaPixelId: '', clarityId: '' },
  ads: { adsenseClient: '', autoAds: false, adsTxt: '', withoutConsent: 'non_personalised' },
  privacy: {
    legalName: 'Vamigo Media (OPC) Pvt. Ltd.',
    postalAddress: 'Pune, Maharashtra',
    officerName: 'Ravi Menon',
    officerEmail: 'grievance@stockvirtue.test',
    officerPhone: '+91 98765 43210',
    responseDays: 30,
  },
};
const seedOf = (k: string) => JSON.parse(readFileSync(join(__dirname, 'seed', 'legal', `${k}.json`), 'utf8')) as { content: Row; revision: Row };

async function setup() {
  const db = new MemoryDb();
  db.settings = { id: 'singleton', contactEmail: '', config: clone(SETTINGS_CONFIG) };
  db.addVersion('2026-11', { announce: false });
  db.cookieVersions.push({ version: 1, services: { analytics: ['Google Analytics'], advertising: [] }, reason: 'seed', createdAt: new Date() });
  db.staff.push({ id: 'staff-chief', email: 'chief@sv.test' }, { id: 'staff-chief2', email: 'chief2@sv.test' });
  const bus = new FakeRedisBus();
  const audits: Row[] = [];
  const tags: string[][] = [];
  const audit = { record: async (e: Row) => void audits.push(e) };
  const cache = { invalidate: async (_r: string, t: string[]) => void tags.push(t) };
  const config = fakeConfig();
  const legal = new LegalRecordService(db as never, audit as never, { get: () => ({ publicUrl: '' }) } as never);
  const media = { readyIds: async (ids: string[]) => new Set(ids) };
  const content = new SiteContentService(db as never, audit as never, cache as never, legal, media as never);
  const cookies = new CookieConsentService(db as never, audit as never);
  const notice = new PrivacyNoticeService(db as never, { client: bus.client() } as never);
  await notice.onModuleInit();
  const consent = new ConsentService(db as never, notice);
  const gate = new NoticeGateService(notice, consent, db as never, audit as never, config as never);
  const mail = { para: (h: string) => `<p>${h}</p>`, button: (l: string, u: string) => `<a href="${u}">${l}</a>`, notify: jest.fn(async () => undefined) };
  const svc = new PrivacyNoticePublishService(db as never, audit as never, content, legal, cookies, cache as never, notice, gate, mail as never, config as never);
  const rows: Record<string, Row> = {};
  for (const key of ['privacy', 'privacy-hi']) {
    const f = seedOf(key);
    const row = await db.siteContent.create({
      data: { key, kind: 'LEGAL', status: 'LIVE', lang: FIXED_ITEMS[key as 'privacy'].lang, title: FIXED_ITEMS[key as 'privacy'].title, schemaVersion: SCHEMA_VERSION },
    });
    const rev = await db.siteContentRevision.create({
      data: {
        contentId: row.id,
        number: 1,
        schemaVersion: SCHEMA_VERSION,
        content: f.content,
        contentHash: contentHash(f.content),
        change: 'SEED',
        noticeVersion: '2026-11',
        dateShown: new Date(f.revision.dateShown),
        dateLabel: f.revision.dateLabel,
        liveValues: legal.valuesFor(f.content, db.settings, '2026-11'),
        publishedByEmail: 'seed',
      },
    });
    await db.siteContent.update({ where: { id: row.id }, data: { publishedRevisionId: rev.id } });
    rows[key] = db.content.find((r) => r.id === row.id)!;
  }
  /** Puts a draft on an item, as a save would. */
  const draft = (key: 'privacy' | 'privacy-hi', c: Row, restoredFromId: string | null = null) => {
    const r = rows[key];
    r.draft = clone(c);
    r.draftVersion += 1;
    r.draftRestoredFromId = restoredFromId;
    return r.draftVersion as number;
  };
  const live = (key: 'privacy' | 'privacy-hi') => clone(db.revisions.find((x) => x.id === rows[key].publishedRevisionId)!);
  return { db, bus, svc, notice, audits, tags, mail, draft, live, rows, cookies };
}

/** The first plain text node of the body (outside tables and lists). */
function firstText(c: Row): Row {
  for (const n of c.body.content) {
    if (n.type !== 'paragraph') continue;
    const t = (n.content ?? []).find((x: Row) => x.type === 'text' && x.text.length > 10);
    if (t) return t;
  }
  throw new Error('no text');
}
/** A copy with `n` new words added to one paragraph. */
function withWords(base: Row, n: number): Row {
  const c = clone(base);
  const t = firstText(c);
  t.text = `${t.text} ${Array.from({ length: n }, (_, i) => `extra${i}`).join(' ')}`;
  return c;
}
function withTableRow(base: Row): Row {
  const c = clone(base);
  const table = c.body.content.find((n: Row) => n.type === 'table');
  table.content.push(clone(table.content[table.content.length - 1]));
  return c;
}
function withH2(base: Row): Row {
  const c = clone(base);
  c.body.content.push(
    { type: 'heading', attrs: { level: 2, anchor: 'a-new-section' }, content: [{ type: 'text', text: 'A new section' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'New words.' }] },
  );
  return c;
}

const SUM_EN = 'We now share order statistics with a new analytics provider.';
const SUM_HI = 'हम अब ऑर्डर के आँकड़े एक नए एनालिटिक्स प्रदाता के साथ साझा करते हैं।';

describe('the privacy notice publish (§5.1–§5.3)', () => {
  const open: PrivacyNoticeService[] = [];
  afterEach(async () => {
    while (open.length) await open.pop()!.onModuleDestroy();
  });
  const make = async () => {
    const s = await setup();
    open.push(s.notice);
    return s;
  };

  describe('minor changes and the small-fix guard (W7 decision 1)', () => {
    it('40 changed words pass for an Admin; the version stays; every minor publish emails the Super Admins', async () => {
      const s = await make();
      const v = s.draft('privacy', withWords(s.live('privacy').content, 40));
      const res = await s.svc.publish(ADMIN, { change: 'MINOR', en: { draftVersion: v }, summaryEn: 'Fixed a typo.' }, CLIENT);
      expect(res.version).toBe('2026-11');
      expect(res.revisions).toEqual([expect.objectContaining({ key: 'privacy', number: 2, change: 'MINOR', noticeVersion: '2026-11' })]);
      expect(s.db.noticeVersions).toHaveLength(1);
      await new Promise((r) => setImmediate(r));
      expect(s.mail.notify).toHaveBeenCalledTimes(2);
      const call = s.mail.notify.mock.calls[0] as unknown as string[];
      expect(call[0]).toBe('chief@sv.test');
      expect(call[4]).toContain('Minor change to the privacy notice by admin@sv.test: Fixed a typo.');
      expect(call[4]).toContain('http://localhost:3101/admin/pages/privacy/history?revision=');
      expect(s.audits.find((a) => a.action === 'privacy.notice.publish')).toMatchObject({
        entityType: 'PrivacyNoticeVersion',
        entityId: '2026-11',
        meta: { version: '2026-11', change: 'MINOR', wordsChanged: { privacy: 40 } },
      });
      expect(s.tags).toEqual([['content:privacy']]);
      expect(s.bus.keys.get(NOTICE_GEN_KEY)).toBeUndefined(); // a minor change asks nobody again
    });

    it('41 words → 403 minor_needs_super_admin for an Admin, 200 for a Super Admin', async () => {
      const s = await make();
      const v = s.draft('privacy', withWords(s.live('privacy').content, 41));
      await expect(s.svc.publish(ADMIN, { change: 'MINOR', en: { draftVersion: v }, summaryEn: 'More words.' }, CLIENT)).rejects.toMatchObject({
        status: 403,
        response: {
          code: 'minor_needs_super_admin',
          message: 'This is more than a small fix (41 words changed). A Super Admin must publish it, as a minor or a material change.',
          wordsChanged: 41,
        },
      });
      expect(s.db.revisions).toHaveLength(2);
      await expect(s.svc.publish(CHIEF, { change: 'MINOR', en: { draftVersion: v } }, CLIENT)).resolves.toMatchObject({ version: '2026-11' });
    });

    it('an added table row or H2 → 403 for an Admin; the same as a Super Admin → 200', async () => {
      const s = await make();
      let v = s.draft('privacy', withTableRow(s.live('privacy').content));
      await expect(s.svc.publish(ADMIN, { change: 'MINOR', en: { draftVersion: v }, summaryEn: 'A row.' }, CLIENT)).rejects.toMatchObject({
        status: 403,
        response: { code: 'minor_needs_super_admin', structure: ['a table row added'] },
      });
      await expect(s.svc.publish(CHIEF, { change: 'MINOR', en: { draftVersion: v } }, CLIENT)).resolves.toBeTruthy();
      v = s.draft('privacy-hi', withH2(s.live('privacy-hi').content));
      await expect(s.svc.publish(ADMIN, { change: 'MINOR', hi: { draftVersion: v }, summaryEn: 'A section.' }, CLIENT)).rejects.toMatchObject({
        status: 403,
        response: { code: 'minor_needs_super_admin' },
      });
      await expect(s.svc.publish(CHIEF, { change: 'MINOR', hi: { draftVersion: v } }, CLIENT)).resolves.toBeTruthy();
    });

    it('an Admin’s minor change needs a summary; a Viewer can’t publish; a stale draft is 409', async () => {
      const s = await make();
      const v = s.draft('privacy', withWords(s.live('privacy').content, 2));
      await expect(s.svc.publish(ADMIN, { change: 'MINOR', en: { draftVersion: v } }, CLIENT)).rejects.toMatchObject({ status: 400, response: { code: 'invalid_content' } });
      await expect(s.svc.publish(VIEWER, { change: 'MINOR', en: { draftVersion: v }, summaryEn: 'x' }, CLIENT)).rejects.toMatchObject({ status: 403 });
      await expect(s.svc.publish(ADMIN, { change: 'MINOR', en: { draftVersion: v - 1 }, summaryEn: 'x' }, CLIENT)).rejects.toMatchObject({ status: 409, response: { code: 'stale_draft' } });
    });

    it('keep-date keeps the "Updated" date on a minor change', async () => {
      const s = await make();
      const before = s.live('privacy');
      const v = s.draft('privacy', withWords(before.content, 1));
      await s.svc.publish(ADMIN, { change: 'MINOR', en: { draftVersion: v }, summaryEn: 'Typo.', keepDate: true }, CLIENT);
      const after = s.live('privacy');
      expect(after.dateShown).toEqual(before.dateShown);
      expect(after.dateLabel).toBe('3 November 2026');
    });

    it('a minor publish never starts a cookie choice version', async () => {
      const s = await make();
      const v = s.draft('privacy', withWords(s.live('privacy').content, 3));
      await s.svc.publish(CHIEF, { change: 'MINOR', en: { draftVersion: v }, affectsCookies: true } as never, CLIENT);
      expect(s.db.cookieVersions).toHaveLength(1);
    });
  });

  describe('material changes', () => {
    const material = (s: Awaited<ReturnType<typeof setup>>, extra: Row = {}) => {
      const en = s.draft('privacy', withWords(s.live('privacy').content, 60));
      const hi = s.draft('privacy-hi', withWords(s.live('privacy-hi').content, 60));
      return {
        change: 'MATERIAL' as const,
        en: { draftVersion: en },
        hi: { draftVersion: hi },
        summaryEn: SUM_EN,
        summaryHi: SUM_HI,
        affectsAnalytics: false,
        affectsCookies: false,
        ...extra,
      };
    };

    it('needs legal.material: an Admin’s material publish → 403', async () => {
      const s = await make();
      const id = await s.notice.nextId();
      await expect(s.svc.publish(ADMIN, { ...material(s), confirmVersion: id }, CLIENT)).rejects.toMatchObject({ status: 403 });
    });

    it('needs both languages, both summaries, both answers and the typed id', async () => {
      const s = await make();
      const id = await s.notice.nextId();
      const dto = { ...material(s), confirmVersion: id };
      await expect(s.svc.publish(CHIEF, { ...dto, hi: undefined }, CLIENT)).rejects.toMatchObject({ status: 400, response: { code: 'material_needs_both_languages' } });
      await expect(s.svc.publish(CHIEF, { ...dto, summaryHi: 'short' }, CLIENT)).rejects.toMatchObject({ status: 400, response: { code: 'invalid_content' } });
      await expect(s.svc.publish(CHIEF, { ...dto, affectsAnalytics: undefined }, CLIENT)).rejects.toMatchObject({ status: 400, response: { code: 'material_questions_required' } });
      await expect(s.svc.publish(CHIEF, { ...dto, affectsCookies: undefined }, CLIENT)).rejects.toMatchObject({ status: 400, response: { code: 'material_questions_required' } });
      await expect(s.svc.publish(CHIEF, { ...dto, confirmVersion: '2027-01' }, CLIENT)).rejects.toMatchObject({ status: 400, response: { code: 'version_confirmation_mismatch', nextId: id } });
      // An unchanged Hindi draft: one language alone isn't a material change.
      s.draft('privacy-hi', s.live('privacy-hi').content);
      await expect(s.svc.publish(CHIEF, { ...dto, hi: { draftVersion: s.rows['privacy-hi'].draftVersion } }, CLIENT)).rejects.toMatchObject({
        response: { code: 'material_needs_both_languages' },
      });
      expect(s.db.noticeVersions).toHaveLength(1);
    });

    it('publishes both languages under a new id with both answers stored, reloads, and asks everyone again', async () => {
      const s = await make();
      const id = await s.notice.nextId();
      const res = await s.svc.publish(CHIEF, { ...material(s, { affectsAnalytics: true }), confirmVersion: id }, CLIENT);
      expect(res.version).toBe(id);
      expect(res.cookieVersion).toBeUndefined();
      expect(s.db.noticeVersions.at(-1)).toMatchObject({ id, summaryEn: SUM_EN, summaryHi: SUM_HI, announce: true, affectsAnalytics: true, affectsCookies: false });
      for (const key of ['privacy', 'privacy-hi'] as const) {
        const rev = s.live(key);
        expect(rev).toMatchObject({ change: 'MATERIAL', noticeVersion: id, number: 2 });
        expect(rev.liveValues['notice.version']).toBe(id);
        expect(s.rows[key].draft).toBeNull();
      }
      expect(s.notice.current().version).toBe(id);
      expect(s.bus.keys.get(NOTICE_GEN_KEY)).toBe('1');
      expect(s.tags).toEqual([['content:privacy', 'content:privacy-hi', 'site-chrome']]);
      expect(s.db.cookieVersions).toHaveLength(1); // answered No: no new cookie version
      expect(s.mail.notify).not.toHaveBeenCalled();
      expect(s.audits.filter((a) => a.action === 'site.legal.publish')).toHaveLength(2);
      expect(s.audits.find((a) => a.action === 'privacy.notice.publish')!.meta).toMatchObject({ version: id, change: 'MATERIAL', affectsAnalytics: true, affectsCookies: false });
      // The lock order: privacy-notice, the two items in key order, nothing else.
      const locks = s.db.raw.filter((r) => r.includes('pg_advisory_xact_lock(')).map((r) => r.replace(/.*hashtext\(/, ''));
      expect(locks).toEqual([expect.stringContaining("'privacy-notice'"), expect.stringContaining('"site-content:privacy"'), expect.stringContaining('"site-content:privacy-hi"')]);
    });

    it('a material Yes to the cookies question starts cookie choice version +1 (reason notice) and refreshes site-settings', async () => {
      const s = await make();
      const id = await s.notice.nextId();
      const res = await s.svc.publish(CHIEF, { ...material(s, { affectsCookies: true }), confirmVersion: id }, CLIENT);
      expect(res.cookieVersion).toBe(2);
      expect(s.db.cookieVersions.at(-1)).toMatchObject({ version: 2, reason: 'notice', noticeVersion: id, services: { analytics: ['Google Analytics'], advertising: [] } });
      expect(s.tags).toEqual([['content:privacy', 'content:privacy-hi', 'site-chrome', 'site-settings']]);
      expect(s.audits.find((a) => a.action === 'privacy.cookies.version')!.meta).toMatchObject({ version: 2, reason: 'notice', noticeVersion: id });
      expect(s.notice.cookieVersion()).toBe(2);
      const locks = s.db.raw.filter((r) => r.includes('pg_advisory_xact_lock(')).map((r) => r.replace(/.*hashtext\(/, ''));
      expect(locks.at(-1)).toContain("'cookie-consent'");
    });

    it('a restored 2026-11 draft published as MINOR under 2027-03 → 409 material_required for everyone', async () => {
      const s = await make();
      const seedRev = s.live('privacy');
      const id = await s.notice.nextId();
      await s.svc.publish(CHIEF, { ...material(s), confirmVersion: id }, CLIENT);
      const v = s.draft('privacy', withWords(seedRev.content, 1), seedRev.id);
      for (const who of [ADMIN, CHIEF]) {
        await expect(s.svc.publish(who, { change: 'MINOR', en: { draftVersion: v }, summaryEn: 'Back.' }, CLIENT)).rejects.toMatchObject({
          status: 409,
          response: { code: 'material_required', restoredVersion: '2026-11' },
        });
      }
      // A restore of a text under the current version is still a minor change.
      const cur = s.live('privacy');
      const v2 = s.draft('privacy', withWords(cur.content, 1), cur.id);
      await expect(s.svc.publish(CHIEF, { change: 'MINOR', en: { draftVersion: v2 } }, CLIENT)).resolves.toMatchObject({ version: id });
    });
  });

  it('GET staff/site/privacy-notice: versions with both answers, the next id, the code facts, the cookie version and the gate', async () => {
    const s = await make();
    const o = await s.svc.overview(ADMIN);
    expect(o.current).toMatchObject({ version: '2026-11', affectsAnalytics: false, affectsCookies: false });
    expect(o.versions).toHaveLength(1);
    expect(o.nextId).toBe(await s.notice.nextId());
    expect(o.codeFacts).toMatchObject({ inactiveYears: 3, retention: { deletedAccounts: 365, deviceTokens: 270 } });
    expect(o.codeFacts.recipients).toContain('Google Firebase Authentication');
    expect(o.codeFacts.cookieNames.necessary).toEqual(['sv_consent']);
    expect(o.cookie).toMatchObject({ version: 1, reason: 'seed' });
    expect(o.gate).toEqual({ enabled: false, forcedOff: false });
    await expect(s.svc.overview(VIEWER)).rejects.toMatchObject({ status: 403 });
    await expect(s.svc.overview(staffActor('site', ['site.manage']))).rejects.toMatchObject({ status: 403 });
  });
});

describe('the small-fix word diff', () => {
  const w = (s: string) => s.split(' ').filter(Boolean);
  it('counts insertions plus deletions', () => {
    expect(wordDiff(w('a b c'), w('a b c'))).toBe(0);
    expect(wordDiff(w('a b c'), w('a x c'))).toBe(2);
    expect(wordDiff(w('a b c'), w('a b c d e'))).toBe(2);
    expect(wordDiff([], w('a b'))).toBe(2);
  });
  it('aligns equal blocks first', () => {
    expect(blockWordDiff(['one two', 'three four', 'five'], ['one two', 'three four', 'five'])).toBe(0);
    expect(blockWordDiff(['one two', 'three four', 'five'], ['one two', 'three for', 'five'])).toBe(2);
    expect(blockWordDiff(['one two', 'five'], ['one two', 'new block here', 'five'])).toBe(3);
  });
});
