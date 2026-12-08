import { BadRequestException } from '@nestjs/common';
import { EMPTY_HUBS, parseHubs } from './hubs';
import { NewsHubsService } from './hubs.service';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

describe('news section pages: parseHubs', () => {
  it('keeps known hubs, uuids, order; drops repeats and junk', () => {
    expect(
      parseHubs({
        hubs: { markets: [B, A, B, 'nope', 7], ipo: 'x', other: [A] },
      }),
    ).toEqual({ ...EMPTY_HUBS, markets: [B, A] });
    expect(parseHubs(null)).toEqual(EMPTY_HUBS);
    expect(parseHubs([] as never)).toEqual(EMPTY_HUBS);
  });
});

describe('NewsHubsService', () => {
  type Cat = {
    id: string;
    slug: string;
    name: string;
    description: string;
    isActive: boolean;
    parentId: string | null;
  };
  const cats: Cat[] = [
    {
      id: A,
      slug: 'stock-market',
      name: 'Stock market',
      description: 'Stocks',
      isActive: true,
      parentId: null,
    },
    {
      id: B,
      slug: 'economy',
      name: 'Economy',
      description: '',
      isActive: true,
      parentId: null,
    },
    {
      id: C,
      slug: 'derivatives',
      name: 'Derivatives',
      description: '',
      isActive: true,
      parentId: A,
    },
  ];
  function service(stored: unknown = null, extra: Cat[] = []) {
    const all = [...cats, ...extra];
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
            version: 2,
            updatedAt: new Date(),
            updatedById: null,
          };
    const withChildren = (c: Cat) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      description: c.description,
      children: all
        .filter((x) => x.parentId === c.id && x.isActive)
        .map((x) => ({ id: x.id, slug: x.slug, name: x.name })),
    });
    const prisma = {
      siteConfig: { findUnique: jest.fn(async () => row) },
      staffProfile: { findUnique: jest.fn(async () => null) },
      newsCategory: {
        findMany: jest.fn(
          async (q: {
            where?: { id?: { in: string[] }; isActive?: boolean };
          }) => {
            let list = all;
            if (q.where?.id)
              list = list.filter((c) => q.where!.id!.in.includes(c.id));
            if (q.where?.isActive) list = list.filter((c) => c.isActive);
            return list.map((c) => ({
              ...withChildren(c),
              isActive: c.isActive,
              parent: null,
              _count: { articles: 3 },
            }));
          },
        ),
        findFirst: jest.fn(async (q: { where: { slug: string } }) => {
          const c = all.find((x) => x.slug === q.where.slug && x.isActive);
          return c ? withChildren(c) : null;
        }),
      },
      $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn({
          siteConfig: {
            create: async ({ data }: { data: { value: unknown } }) => {
              row = {
                value: data.value,
                version: 1,
                updatedAt: new Date(),
                updatedById: null,
              };
            },
            updateMany: async ({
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
          },
        }),
      ),
    };
    const audit = { record: jest.fn(async () => undefined) };
    const cache = { invalidate: jest.fn(async () => undefined) };
    return {
      svc: new NewsHubsService(prisma as never, audit as never, cache as never),
      cache,
      audit,
    };
  }
  const actor = {
    userId: 'u',
    staffId: 's',
    email: 'e',
    roles: [],
    permissions: new Set(['site.manage']),
  } as never;
  const client = { ip: '1', userAgent: 'j' } as never;

  it('nothing picked: the category with the hub slug stands in, else no stories', async () => {
    const { svc } = service(null, [
      {
        id: '44444444-4444-4444-8444-444444444444',
        slug: 'markets',
        name: 'Markets desk',
        description: '',
        isActive: true,
        parentId: null,
      },
    ]);
    const m = await svc.resolve('markets');
    expect(m.configured).toBe(false);
    expect(m.categories.map((c) => c.name)).toEqual(['Markets desk']);
    const ipo = await svc.resolve('ipo');
    expect(ipo).toEqual({ ids: [], categories: [], configured: false });
  });

  it('picked categories in their order, with active subcategories in the ids', async () => {
    const { svc } = service({ hubs: { markets: [B, A] } });
    const r = await svc.resolve('markets');
    expect(r.configured).toBe(true);
    expect(r.categories.map((c) => c.slug)).toEqual([
      'economy',
      'stock-market',
    ]);
    expect(r.ids.sort()).toEqual([A, B, C].sort());
  });

  it('saves with the version, refreshes the news cache, refuses repeats and unknown ids', async () => {
    const { svc, cache, audit } = service();
    const out = await svc.update(
      actor,
      { version: 0, hubs: { markets: [A, B], ipo: [] } },
      client,
    );
    expect(out.version).toBe(1);
    expect(out.hubs.find((h) => h.slug === 'markets')?.categoryIds).toEqual([
      A,
      B,
    ]);
    expect(cache.invalidate).toHaveBeenCalledWith('hubs');
    expect((audit.record.mock.calls[0] as unknown[])[0]).toMatchObject({
      action: 'site.hubs.update',
    });
    await expect(
      svc.update(actor, { version: 0, hubs: {} }, client),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      svc.update(actor, { version: 1, hubs: { ipo: [A, A] } }, client),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.update(
        actor,
        { version: 1, hubs: { ipo: ['55555555-5555-4555-8555-555555555555'] } },
        client,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
