// LOCAL TEST FILE (W7 M7.2, addendum §2.4, §5.6, §7.1, §7.5): run it, never stage it.
import { LegalRecordService } from './legal-record.service';
import { FIXED_ITEMS } from './registry';
import { PublicSiteContentService } from './public-site-content.service';
import { SiteContentCache } from './site-content.cache';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
const DAY = 86_400_000;

const TERMS_CONTENT = {
  seo: { title: 'Terms & Conditions', description: [{ type: 'text', text: 'The terms.' }] },
  title: 'Terms & Conditions',
  summary: [{ type: 'text', text: 'The terms of ' }, { type: 'token', attrs: { name: 'site.name' } }],
  body: { type: 'doc', content: [] },
};

function setup(o: { missing?: boolean; noticeAgoDays?: number | null; announce?: boolean } = {}) {
  const rev = (id: string, contentId: string, content: unknown, extra: Row = {}): Row => ({
    id,
    contentId,
    number: 1,
    schemaVersion: 1,
    content,
    publishedAt: new Date('2026-11-05T06:00:00Z'),
    dateShown: new Date('2026-11-02T18:30:00Z'),
    dateLabel: '3 November 2026',
    noticeVersion: null,
    change: 'SEED',
    liveValues: { 'site.name': 'StockVirtue' },
    ...extra,
  });
  const rows: Row[] = [
    { id: 'c-terms', key: 'terms', kind: 'LEGAL', lang: 'en', status: 'LIVE', slug: null, previousSlugs: [], publishedRevisionId: 'r-terms', title: 'Terms' },
    { id: 'c-privacy', key: 'privacy', kind: 'LEGAL', lang: 'en', status: 'LIVE', slug: null, previousSlugs: [], publishedRevisionId: 'r-privacy', title: 'Privacy' },
    { id: 'c-home', key: 'home', kind: 'DESIGNED', lang: 'en', status: 'DRAFT', slug: null, previousSlugs: [], publishedRevisionId: null, draft: {}, title: 'Home' },
    {
      id: 'c-page',
      key: 'c-page',
      kind: 'CUSTOM',
      lang: 'en',
      status: 'LIVE',
      slug: 'refunds',
      previousSlugs: ['refund-policy'],
      publishedRevisionId: 'r-page',
      title: 'Refund policy',
    },
  ];
  const revs: Row[] = [
    rev('r-terms', 'c-terms', TERMS_CONTENT),
    rev('r-privacy', 'c-privacy', TERMS_CONTENT, { noticeVersion: '2026-11' }),
    rev('r-page', 'c-page', {
      title: 'Refund policy',
      intro: '',
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Write to ' }, { type: 'token', attrs: { name: 'site.name' } }] }] },
      seo: { title: '', description: '', noindex: true },
      showUpdated: false,
    }),
  ];
  const fail = () => {
    if (o.missing) throw Object.assign(new Error('The table `public.site_content` does not exist'), { code: 'P2021' });
  };
  const withRev = (r?: Row) => (r ? { ...r, publishedRevision: revs.find((x) => x.id === r.publishedRevisionId) ?? null } : null);
  const version =
    o.noticeAgoDays === null || o.noticeAgoDays === undefined
      ? { id: '2026-11', seq: 1, materialAt: new Date('2026-11-02T18:30:00Z'), announce: false, summaryEn: '', summaryHi: '' }
      : { id: '2027-03', seq: 2, materialAt: new Date(Date.now() - o.noticeAgoDays * DAY), announce: o.announce ?? true, summaryEn: 'What changed.', summaryHi: 'क्या बदला।' };
  const prisma = {
    siteContent: {
      findUnique: async ({ where }: Row) => (fail(), withRev(rows.find((r) => (where.key ? r.key === where.key : r.slug === where.slug)))),
      findFirst: async ({ where }: Row) =>
        (fail(), rows.find((r) => r.kind === 'CUSTOM' && r.status === 'LIVE' && r.previousSlugs.includes(where.previousSlugs.has)) ?? null),
      findMany: async () => (fail(), rows.filter((r) => r.status === 'LIVE' && r.publishedRevisionId).map(withRev)),
    },
    privacyNoticeVersion: { findFirst: async () => version },
    siteSetting: { findUnique: async () => ({ contactEmail: '', config: {} }) },
    $queryRaw: async () => [{ ok: !o.missing }],
  };
  const cache = { get: (_k: string, load: () => Promise<unknown>) => load() };
  const media = { resolve: async (c: unknown) => c };
  const legal = new LegalRecordService(prisma as never, {} as never, { get: () => ({ publicUrl: '' }) } as never);
  return new PublicSiteContentService(prisma as never, cache as never, media as never, legal);
}

describe('public site content (W7 §7.1)', () => {
  it('answers 404 not_published for a built-in item, and 404 for chrome or an unknown key', async () => {
    const svc = setup();
    await expect(svc.content('home')).rejects.toMatchObject({ status: 404, response: { code: 'not_published' } });
    await expect(svc.content('features')).rejects.toMatchObject({ status: 404, response: { code: 'not_published' } });
    await expect(svc.content('chrome')).rejects.toMatchObject({ status: 404, response: { code: 'not_found' } });
    await expect(svc.content('nope')).rejects.toMatchObject({ status: 404, response: { code: 'not_found' } });
  });

  it('serves a live legal document with its revision and live values', async () => {
    const r = (await setup().content('terms')) as Row;
    expect(Object.keys(r).sort()).toEqual(['content', 'key', 'kind', 'lang', 'liveValues', 'revision']);
    expect(r).toMatchObject({ key: 'terms', kind: 'LEGAL', lang: 'en', liveValues: { 'site.name': 'StockVirtue' } });
    expect(Object.keys(r.revision).sort()).toEqual(['change', 'dateLabel', 'dateShown', 'noticeVersion', 'number', 'publishedAt']);
  });

  describe('the notice line (§5.6)', () => {
    it('privacy carries notice: null while the current version is not announced', async () => {
      expect(((await setup().content('privacy')) as Row).notice).toBeNull();
      expect(((await setup({ noticeAgoDays: 5, announce: false }).content('privacy')) as Row).notice).toBeNull();
    });
    it('an announced change shows on /privacy for 90 days and in the footer for 30', async () => {
      const ten = setup({ noticeAgoDays: 10 });
      const notice = ((await ten.content('privacy')) as Row).notice;
      expect(notice).toMatchObject({ version: '2027-03', summaryEn: 'What changed.', summaryHi: 'क्या बदला।' });
      expect(notice.showUntil.getTime() - notice.materialAt.getTime()).toBe(90 * DAY);
      const line = ((await ten.chrome()) as Row).noticeLine;
      expect(line.until.getTime() - line.date.getTime()).toBe(30 * DAY);
      const forty = setup({ noticeAgoDays: 40 });
      expect(((await forty.chrome()) as Row).noticeLine).toBeNull();
      expect(((await forty.content('privacy')) as Row).notice).not.toBeNull();
      expect(((await setup({ noticeAgoDays: 91 }).content('privacy')) as Row).notice).toBeNull();
    });
  });

  it('serves the built-in chrome as nulls', async () => {
    expect(await setup().chrome()).toEqual({ menus: null, footer: null, notFound: null, noticeLine: null });
  });

  it('serves a live custom page with values resolved at read time, and { movedTo } for its old slug', async () => {
    const svc = setup();
    const page = (await svc.page('refunds')) as Row;
    expect(page).toMatchObject({ slug: 'refunds', title: 'Refund policy', showUpdated: false, seo: { noindex: true }, liveValues: { 'site.name': 'StockVirtue' } });
    expect(await svc.page('refund-policy')).toEqual({ movedTo: 'refunds' });
    await expect(svc.page('careers')).rejects.toMatchObject({ status: 404 });
    await expect(svc.page('Bad Slug')).rejects.toMatchObject({ status: 404 });
  });

  it('lists every fixed page with a path, and the live custom pages', async () => {
    const idx = (await setup().contentIndex()) as Row;
    expect(idx.fixed.map((f: Row) => f.key)).toEqual(Object.values(FIXED_ITEMS).filter((i) => i.path).map((i) => i.key));
    expect(idx.fixed.find((f: Row) => f.key === 'terms').updatedAt).toEqual(new Date('2026-11-05T06:00:00Z'));
    expect(idx.fixed.find((f: Row) => f.key === 'home').updatedAt).toBeNull();
    expect(idx.custom).toEqual([{ slug: 'refunds', title: 'Refund policy', updatedAt: new Date('2026-11-05T06:00:00Z'), noindex: true }]);
  });

  it('answers 503 site_cms_unavailable when the W7 tables are missing (§2.4)', async () => {
    const svc = setup({ missing: true });
    for (const call of [() => svc.content('terms'), () => svc.chrome(), () => svc.page('refunds'), () => svc.contentIndex()]) {
      await expect(call()).rejects.toMatchObject({ status: 503, response: { code: 'site_cms_unavailable' } });
    }
  });
});

describe('SiteContentCache (§7.1, §7.5)', () => {
  const make = (down = false) => {
    const kv = new Map<string, string>();
    const scheduled: [string, string[]][] = [];
    const client = {
      get: async (k: string) => {
        if (down) throw new Error('redis down');
        return kv.get(k) ?? null;
      },
      set: async (k: string, v: string) => {
        if (down) throw new Error('redis down');
        kv.set(k, v);
        return 'OK';
      },
      incr: async (k: string) => {
        if (down) throw new Error('redis down');
        const n = Number(kv.get(k) ?? '0') + 1;
        kv.set(k, String(n));
        return n;
      },
    };
    const cache = new SiteContentCache({ client } as never, { schedule: (r: string, t: string[]) => void scheduled.push([r, t]) } as never);
    return { cache, kv, scheduled };
  };

  it('caches under the generation; one invalidate retires every answer and schedules the tags once each', async () => {
    const { cache, kv, scheduled } = make();
    let loads = 0;
    const load = async () => ({ n: ++loads });
    expect(await cache.get('content:terms', load)).toEqual({ n: 1 });
    expect(await cache.get('content:terms', load)).toEqual({ n: 1 });
    expect([...kv.keys()]).toContain('site:pub:v0:content:terms');
    await cache.invalidate('publish terms', ['content:terms', 'content:terms']);
    expect(await cache.get('content:terms', load)).toEqual({ n: 2 });
    expect(kv.get('site:pub:gen')).toBe('1');
    expect(scheduled).toEqual([['publish terms', ['content:terms']]]);
  });

  it('with Redis down, reads go to the database and invalidate never throws', async () => {
    const { cache, scheduled } = make(true);
    expect(await cache.get('chrome', async () => 'fresh')).toBe('fresh');
    await expect(cache.invalidate('settings', ['content:privacy'])).resolves.toBeUndefined();
    expect(scheduled).toEqual([['settings', ['content:privacy']]]);
  });
});
