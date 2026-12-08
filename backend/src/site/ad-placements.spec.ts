import { ForbiddenException } from '@nestjs/common';
import {
  AD_PLACEMENT_IDS,
  cleanCreative,
  cleanPlacement,
  codeChanged,
  emptyPlacements,
  linkUrl,
  livePlacements,
  parsePlacements,
  type AdProblem,
} from './ad-placements';
import { AdPlacementsService } from './ad-placements.service';

describe('ad placements: checks', () => {
  const clean = (raw: unknown) => {
    const problems: AdProblem[] = [];
    return { creative: cleanCreative(raw, 'x.creative', problems), problems };
  };

  it('accepts each kind of ad and normalises it', () => {
    expect(
      clean({ type: 'adsense', slot: ' 1234567890 ', format: 'nope' }).creative,
    ).toEqual({
      type: 'adsense',
      slot: '1234567890',
      format: 'auto',
    });
    expect(
      clean({
        type: 'image',
        imageUrl: 'https://cdn.x/a.webp',
        alt: 'Diwali sale',
        link: '/news/ipo',
        width: 728,
        height: 90,
      }).creative,
    ).toEqual({
      type: 'image',
      imageUrl: 'https://cdn.x/a.webp',
      alt: 'Diwali sale',
      link: '/news/ipo',
      width: 728,
      height: 90,
    });
    expect(
      clean({ type: 'video', videoUrl: 'https://cdn.x/a.mp4' }).creative,
    ).toEqual({
      type: 'video',
      videoUrl: 'https://cdn.x/a.mp4',
      posterUrl: '',
      link: '',
      width: null,
      height: null,
    });
    expect(
      clean({ type: 'embed', url: 'https://ads.x/unit', height: 250 }).creative,
    ).toEqual({
      type: 'embed',
      url: 'https://ads.x/unit',
      height: 250,
    });
    expect(
      clean({ type: 'html', code: ' <div>ad</div> ', height: 90 }).creative,
    ).toEqual({
      type: 'html',
      code: '<div>ad</div>',
      height: 90,
    });
  });

  it('refuses http, credentials, script links and bad sizes, naming the field', () => {
    expect(
      clean({ type: 'image', imageUrl: 'http://x/a.png', alt: 'a', link: '/' })
        .problems[0].path,
    ).toBe('x.creative.imageUrl');
    expect(
      clean({
        type: 'image',
        imageUrl: 'https://u:p@x/a.png',
        alt: 'a',
        link: '/',
      }).problems,
    ).toHaveLength(1);
    expect(
      clean({
        type: 'image',
        imageUrl: 'https://x/a.png',
        alt: 'a',
        link: 'javascript:alert(1)',
      }).problems[0].path,
    ).toBe('x.creative.link');
    expect(
      clean({ type: 'image', imageUrl: 'https://x/a.png', alt: '', link: '/' })
        .problems[0].path,
    ).toBe('x.creative.alt');
    expect(clean({ type: 'adsense', slot: 'ca-pub-1' }).problems[0].path).toBe(
      'x.creative.slot',
    );
    expect(
      clean({ type: 'embed', url: 'https://x', height: 20 }).problems[0].path,
    ).toBe('x.creative.height');
    expect(
      clean({ type: 'html', code: 'x'.repeat(20_001), height: 90 }).problems[0]
        .path,
    ).toBe('x.creative.code');
    expect(clean({ type: 'flash' }).problems[0].path).toBe('x.creative');
  });

  it('links: https or a path of this site, never protocol-relative', () => {
    expect(linkUrl('/news/markets')).toBe('/news/markets');
    expect(linkUrl('//evil.example/x')).toBeNull();
    expect(linkUrl('/\\evil')).toBeNull();
    expect(linkUrl('https://example.com/a?b=1')).toBe(
      'https://example.com/a?b=1',
    );
  });

  it('a place switched on without an ad is refused; switched off it is fine', () => {
    const problems: AdProblem[] = [];
    cleanPlacement('story-top', { enabled: true, creative: null }, problems);
    expect(problems).toEqual([
      {
        path: 'story-top.creative',
        message: 'Add an ad before switching this place on.',
      },
    ]);
    const ok: AdProblem[] = [];
    expect(
      cleanPlacement(
        'story-top',
        { enabled: false, creative: null, device: 'tv' },
        ok,
      ),
    ).toEqual({
      id: 'story-top',
      enabled: false,
      device: 'all',
      note: '',
      creative: null,
    });
    expect(ok).toEqual([]);
  });

  it('stored data that no longer checks out is switched off, never shown half-made', () => {
    const all = parsePlacements({
      placements: {
        'news-top': {
          enabled: true,
          device: 'mobile',
          creative: { type: 'adsense', slot: '1234567', format: 'auto' },
        },
        'story-end': {
          enabled: true,
          creative: {
            type: 'image',
            imageUrl: 'http://x',
            alt: 'a',
            link: '/',
          },
        },
        'not-a-place': { enabled: true },
      },
    });
    expect(Object.keys(all)).toEqual([...AD_PLACEMENT_IDS]);
    expect(all['news-top'].enabled).toBe(true);
    expect(all['story-end'].enabled).toBe(false);
    expect(livePlacements(all).map((p) => p.id)).toEqual(['news-top']);
    expect(livePlacements(all)[0].device).toBe('mobile');
    expect(parsePlacements(null)).toEqual(emptyPlacements());
  });

  it('only a new or changed code ad counts as a code change', () => {
    const before = emptyPlacements();
    before['story-top'] = {
      id: 'story-top',
      enabled: true,
      device: 'all',
      note: '',
      creative: { type: 'html', code: '<b>a</b>', height: 90 },
    };
    const same = { ...before };
    expect(codeChanged(before, same)).toEqual([]);
    const off = {
      ...before,
      'story-top': { ...before['story-top'], enabled: false },
    };
    expect(codeChanged(before, off)).toEqual([]);
    const edited = {
      ...before,
      'story-top': {
        ...before['story-top'],
        creative: { type: 'html' as const, code: '<b>b</b>', height: 90 },
      },
    };
    expect(codeChanged(before, edited)).toEqual(['story-top']);
  });
});

describe('AdPlacementsService', () => {
  function service(stored: unknown = null) {
    let row: {
      value: unknown;
      version: number;
      updatedAt: Date;
      updatedById: string | null;
    } | null =
      stored === null
        ? null
        : {
            value: stored,
            version: 3,
            updatedAt: new Date(),
            updatedById: null,
          };
    const tx = {
      siteConfig: {
        create: jest.fn(async ({ data }: { data: { value: unknown } }) => {
          row = {
            value: data.value,
            version: 1,
            updatedAt: new Date(),
            updatedById: null,
          };
        }),
        updateMany: jest.fn(
          async ({
            where,
            data,
          }: {
            where: { version: number };
            data: { value: unknown };
          }) => {
            if (!row || row.version !== where.version) return { count: 0 };
            row = { ...row, value: data.value, version: row.version + 1 };
            return { count: 1 };
          },
        ),
      },
    };
    const prisma = {
      siteConfig: { findUnique: jest.fn(async () => row) },
      staffProfile: { findUnique: jest.fn(async () => null) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    };
    const audit = { record: jest.fn(async () => undefined) };
    const svc = new AdPlacementsService(prisma as never, audit as never);
    return { svc, audit, row: () => row };
  }
  const actor = (perms: string[] = ['ads.manage'], roles: string[] = []) =>
    ({
      userId: 'u1',
      staffId: 's1',
      email: 'a@x',
      roles,
      permissions: new Set(perms),
    }) as never;
  const client = { ip: '1.1.1.1', userAgent: 'jest' } as never;

  it('saves one place, keeps the others, audits only what changed', async () => {
    const { svc, audit, row } = service();
    const out = await svc.update(
      actor(),
      {
        version: 0,
        placements: {
          'listing-top': {
            enabled: true,
            device: 'all',
            creative: {
              type: 'image',
              imageUrl: 'https://x/a.webp',
              alt: 'A',
              link: '/news',
            },
          },
        },
      },
      client,
    );
    expect(out.version).toBe(1);
    expect(out.placements.find((p) => p.id === 'listing-top')?.enabled).toBe(
      true,
    );
    expect((audit.record.mock.calls[0] as unknown[])[0]).toMatchObject({
      action: 'site.ads.update',
      meta: { changed: ['listing-top'] },
    });
    expect(row()).not.toBeNull();
    expect((await svc.publicView()).placements.map((p) => p.id)).toEqual([
      'listing-top',
    ]);
  });

  it('refuses ad code without settings.code_injection, and allows it with', async () => {
    const code = {
      'story-end': {
        enabled: true,
        creative: { type: 'html', code: '<div>x</div>', height: 250 },
      },
    };
    const a = service();
    await expect(
      a.svc.update(actor(), { version: 0, placements: code }, client),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const b = service();
    const out = await b.svc.update(
      actor(['ads.manage', 'settings.code_injection']),
      { version: 0, placements: code },
      client,
    );
    expect(out.canEditCode).toBe(true);
    expect((b.audit.record.mock.calls[0] as unknown[])[0]).toMatchObject({
      action: 'site.ads.code',
    });
  });

  it('a stale version is a conflict; unknown places and bad ads are 400s', async () => {
    const { svc } = service({ placements: {} });
    await expect(
      svc.update(actor(), { version: 1, placements: {} }, client),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      svc.update(actor(), { version: 3, placements: { nope: {} } }, client),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      svc.update(
        actor(),
        {
          version: 3,
          placements: {
            'news-top': {
              enabled: true,
              creative: { type: 'adsense', slot: 'x' },
            },
          },
        },
        client,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
