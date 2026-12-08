// LOCAL TEST FILE (W7 M7.2, addendum §7.2, §10.1 "previews.spec.ts"): run it, never stage it.
import { THROTTLER_SKIP } from '@nestjs/throttler/dist/throttler.constants';
import type { StaffPrincipal } from '../staff/staff-request';
import { SitePreviewsController } from './site-content-staff.controller';
import { SiteContentService } from './site-content.service';
import { PREVIEW_GET_LIMIT, PREVIEW_PUT_LIMIT, SitePreviewsService } from './site-previews.service';

const SITE = 'https://stockvirtue.com';

/** The Redis calls the previews and enforceRateLimit make, in memory (one fixed window). */
function fakeRedis() {
  const kv = new Map<string, string>();
  const counters = new Map<string, number>();
  return {
    kv,
    client: {
      eval: async (_script: string, _n: number, key: string) => {
        const c = (counters.get(key) ?? 0) + 1;
        counters.set(key, c);
        return c;
      },
      ttl: async () => 30,
      expire: async () => 1,
      get: async (k: string) => kv.get(k) ?? null,
      set: async (k: string, v: string) => {
        kv.set(k, v);
        return 'OK';
      },
    },
  };
}

const staff = (staffId: string, permissions: string[], roles: string[] = []): StaffPrincipal => ({
  sessionId: `s-${staffId}`,
  staffId,
  userId: `u-${staffId}`,
  email: `${staffId}@sv.test`,
  displayName: staffId,
  roles,
  permissions: new Set(permissions),
  ip: null,
  userAgent: null,
});

const WONT_DO = {
  heading: "What it won't do",
  intro: 'StockVirtue is a simulator, and it has limits worth knowing before you start.',
  items: [
    { id: 'no-real-orders', lead: 'It never places a real order.', body: { value: 'Nothing you do reaches an exchange.', facts: [], fallback: null } },
    { id: 'no-advice', lead: "It doesn't tell you what to buy.", body: { value: 'Nothing here is investment advice.', facts: [], fallback: null } },
    { id: 'simpler-fills', lead: 'Fills are simpler than on the exchange.', body: { value: 'No orders queue ahead of yours.', facts: [], fallback: null } },
  ],
  moreLabel: 'Why these limits',
};

function setup() {
  const redis = fakeRedis();
  const legal = { siteUrl: () => SITE, valuesFor: () => ({}) };
  const media = { readyIds: async () => new Set<string>(), resolve: async (c: unknown) => c };
  const content = new SiteContentService({} as never, {} as never, {} as never, legal as never, media as never);
  const prisma = { siteContent: { findUnique: async () => null }, siteSetting: { findUnique: async () => null } };
  const svc = new SitePreviewsService(redis as never, prisma as never, content, media as never, legal as never);
  return { svc, redis };
}

describe('previews (W7 §7.2, §8.9)', () => {
  it('the preview controller skips the global throttle', () => {
    expect(Reflect.getMetadata(`${THROTTLER_SKIP}default`, SitePreviewsController)).toBe(true);
  });

  it('makes a 30-minute token bound to its staff member, with lenient checks', async () => {
    const { svc, redis } = setup();
    const editor = staff('editor-1', ['site.manage']);
    const half = { ...WONT_DO, heading: 'Wh' }; // half-typed: still previews
    const r = await svc.create(editor, 'wont-do', half);
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.url).toBe(`/preview/${r.token}`);
    const read = await svc.read(editor, r.token);
    expect(read).toMatchObject({ key: 'wont-do', kind: 'SHARED', lang: 'en' });
    expect((read.content as { heading: string }).heading).toBe('Wh');
    expect(redis.kv.size).toBe(1);
    // somebody else's token looks expired
    await expect(svc.read(staff('editor-2', ['site.manage']), r.token)).rejects.toMatchObject({
      status: 404,
      response: { code: 'preview_expired' },
    });
    await expect(svc.read(editor, 'x'.repeat(43))).rejects.toMatchObject({ response: { code: 'preview_expired' } });
  });

  it('needs the permission to edit that kind of item', async () => {
    const { svc } = setup();
    await expect(svc.create(staff('viewer', ['settings.read']), 'wont-do', WONT_DO)).rejects.toMatchObject({ status: 403 });
    await expect(svc.create(staff('site', ['site.manage']), 'terms', { title: 'x' })).rejects.toMatchObject({ status: 403 });
  });

  it(`answers the ${PREVIEW_PUT_LIMIT + 1}st PUT and the ${PREVIEW_GET_LIMIT + 1}st GET in a minute with 429 preview_busy; another staff member is unaffected`, async () => {
    const { svc } = setup();
    const a = staff('editor-a', ['site.manage']);
    const b = staff('editor-b', ['site.manage']);
    const { token } = await svc.create(a, 'wont-do', WONT_DO);
    for (let i = 0; i < PREVIEW_PUT_LIMIT; i++) await svc.update(a, token, WONT_DO);
    await expect(svc.update(a, token, WONT_DO)).rejects.toMatchObject({ status: 429, response: { code: 'preview_busy' } });
    for (let i = 0; i < PREVIEW_GET_LIMIT; i++) await svc.read(a, token);
    await expect(svc.read(a, token)).rejects.toMatchObject({ status: 429, response: { code: 'preview_busy' } });
    const other = await svc.create(b, 'wont-do', WONT_DO);
    await expect(svc.update(b, other.token, WONT_DO)).resolves.toBeUndefined();
    await expect(svc.read(b, other.token)).resolves.toMatchObject({ key: 'wont-do' });
  });
});
