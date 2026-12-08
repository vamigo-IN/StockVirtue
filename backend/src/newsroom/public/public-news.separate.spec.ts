import 'reflect-metadata';
import { PublicNewsService } from './public-news.service';

/**
 * Official updates in the app (6 Nov 2026). The plain latest list is the
 * main news only; a category's own listing shows every story in it; and the
 * categories list says which sections are kept separate, so the app can give
 * them a way in of their own (the website has its front section and page).
 */

/** NewsCache.get without Redis: always loads. */
const passThrough = {
  get: <T>(_key: string, load: () => Promise<T>) => load(),
};

function service(prisma: Record<string, unknown>) {
  return new PublicNewsService(
    prisma as never,
    {} as never, // redis
    passThrough as never,
    { publicImage: () => null } as never, // media
    {} as never, // homepage
    { nameFor: () => null } as never, // company directory
    {} as never, // reader blocks
  );
}

const MAIN_NEWS = {
  OR: [{ categoryId: null }, { category: { keepSeparate: false } }],
};

describe('the public categories list', () => {
  it('says which top-level sections are kept separate; children keep their shape', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        slug: 'markets',
        name: 'Markets',
        description: '',
        keepSeparate: false,
        children: [{ slug: 'derivatives', name: 'Derivatives', description: '' }],
      },
      {
        slug: 'official-updates',
        name: 'Official updates',
        description: 'Releases from the government, the RBI, SEBI and other official bodies.',
        keepSeparate: true,
        children: [],
      },
    ]);
    const out = await service({ newsCategory: { findMany } }).categories();

    const arg = findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ isActive: true, parentId: null });
    expect(arg.select).toMatchObject({
      slug: true,
      name: true,
      description: true,
      keepSeparate: true,
    });
    // Sub-sections are unchanged (the app's chips are top-level sections).
    expect(arg.select.children.select).toEqual({
      slug: true,
      name: true,
      description: true,
    });
    expect(out.map((c) => [c.slug, c.keepSeparate])).toEqual([
      ['markets', false],
      ['official-updates', true],
    ]);
  });
});

describe('which stories a listing shows', () => {
  function listing() {
    const count = jest.fn().mockResolvedValue(0);
    const findMany = jest.fn().mockResolvedValue([]);
    const findFirst = jest.fn().mockResolvedValue({
      id: 'c-official',
      slug: 'official-updates',
      name: 'Official updates',
      description: '',
      parent: null,
      children: [],
    });
    const svc = service({
      newsArticle: { count, findMany },
      newsCategory: { findFirst },
    });
    const and = () =>
      (findMany.mock.calls[0][0] as { where: { AND: unknown[] } }).where.AND;
    return { svc, and };
  }

  it('keeps separate sections out of the plain latest list (the app’s Latest and home feeds)', async () => {
    const { svc, and } = listing();
    await svc.list({ page: 1, limit: 12 });
    expect(and()).toContainEqual(MAIN_NEWS);
  });

  it('shows all of a separate section in its own listing (the app’s chip and section)', async () => {
    const { svc, and } = listing();
    const page = await svc.list({
      page: 1,
      limit: 3,
      category: 'official-updates',
    });
    expect(and()).not.toContainEqual(MAIN_NEWS);
    expect(and()).toContainEqual({ categoryId: { in: ['c-official'] } });
    expect(page).toMatchObject({
      items: [],
      pageSize: 3,
      category: { slug: 'official-updates', name: 'Official updates' },
    });
  });
});
