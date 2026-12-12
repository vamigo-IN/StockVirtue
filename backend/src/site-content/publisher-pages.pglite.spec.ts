/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// Local only (PGlite on :15433, all migrations applied; never committed): the
// one-time publisher policy drafts, and the publish guard on their notes.
process.env.DATABASE_URL =
  'postgresql://postgres:postgres@127.0.0.1:15433/postgres?sslmode=disable';
process.env.DATABASE_POOL_MAX = '4';

import { Logger } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { LegalRecordService } from './legal-record.service';
import { MediaResolver } from './media-resolve';
import { PublisherPagesSeeder } from './publisher-pages.seeder';
import { PUBLISHER_DRAFTS, PUBLISHER_DRAFTS_KEY } from './seed/publisher-pages';
import { SiteContentCache } from './site-content.cache';
import { SiteContentService } from './site-content.service';

const SLUGS = PUBLISHER_DRAFTS.map((d) => d.slug);

describe('Publisher policy drafts (PGlite)', () => {
  let prisma: PrismaService;
  let seeder: PublisherPagesSeeder;
  let pages: SiteContentService;
  const revalidated: string[][] = [];
  const client = { ip: '127.0.0.1', userAgent: 'jest' };
  const actor: any = {
    sessionId: 's',
    staffId: null,
    userId: null,
    email: 'site@sv.test',
    displayName: 'Site',
    roles: [],
    permissions: new Set(['site.manage', 'legal.manage', 'settings.read']),
  };

  async function clean() {
    const rows = await prisma.siteContent.findMany({
      where: { kind: 'CUSTOM', OR: [{ slug: { in: SLUGS } }, { title: 'Taken' }] },
      select: { id: true },
    });
    const ids = rows.map((r) => r.id);
    await prisma.siteContent.updateMany({ where: { id: { in: ids } }, data: { publishedRevisionId: null } });
    await prisma.siteContentRevision.deleteMany({ where: { contentId: { in: ids } } });
    await prisma.siteContent.deleteMany({ where: { id: { in: ids } } });
    await prisma.siteConfig.deleteMany({ where: { key: PUBLISHER_DRAFTS_KEY } });
    await prisma.auditLog.deleteMany({ where: { actorEmail: 'automation (publisher policy drafts)' } });
  }

  const bySlug = (slug: string) => prisma.siteContent.findUnique({ where: { slug } });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    const audit = new AuditService(prisma);
    const legal = new LegalRecordService(prisma, audit, {
      get: () => ({ publicUrl: 'https://stockvirtue.test' }),
    } as never);
    const cache = new SiteContentCache(
      { client: { incr: async () => 1, get: async () => '0' } } as never,
      { schedule: (_r: string, tags: string[]) => revalidated.push(tags) } as never,
    );
    seeder = new PublisherPagesSeeder(prisma, legal, audit);
    pages = new SiteContentService(prisma, audit, cache, legal, new MediaResolver(prisma, {} as never));
    await clean();
  });

  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  it('makes the seven drafts once, never published, with an audit row each', async () => {
    const r = await seeder.run(new Date('2026-12-12T10:00:00Z'));
    expect(r).toEqual({ created: SLUGS, skipped: [] });
    for (const d of PUBLISHER_DRAFTS) {
      const row = await bySlug(d.slug);
      expect(row).toMatchObject({
        kind: 'CUSTOM',
        status: 'DRAFT',
        title: d.content.title,
        draftVersion: 1,
        publishedRevisionId: null,
        createdById: null,
        draftUpdatedById: null,
      });
      expect(row!.key).toBe(row!.id);
      expect(JSON.parse(JSON.stringify(row!.draft))).toEqual(JSON.parse(JSON.stringify(d.content)));
    }
    const audits = await prisma.auditLog.findMany({
      where: { actorEmail: 'automation (publisher policy drafts)', action: 'site.page.create' },
    });
    expect(audits).toHaveLength(7);
    const marker = await prisma.siteConfig.findUnique({ where: { key: PUBLISHER_DRAFTS_KEY } });
    expect(marker?.value).toMatchObject({ created: SLUGS, skipped: [] });

    // A second boot touches nothing, even after a draft is archived.
    const team = await bySlug('team');
    await prisma.siteContent.update({ where: { id: team!.id }, data: { status: 'ARCHIVED', slug: null } });
    await expect(seeder.run()).resolves.toEqual({ done: true, created: [], skipped: [] });
    expect(await bySlug('team')).toBeNull();
  });

  it('lists them under Pages as drafts with their addresses', async () => {
    const list = await pages.list(actor);
    const mine = list.items.filter((i: any) => SLUGS.includes(i.slug));
    expect(mine.map((i: any) => [i.path, i.status])).toEqual(
      expect.arrayContaining([
        ['/editorial-policy', 'DRAFT'],
        ['/ownership-and-funding', 'DRAFT'],
        ['/reader-feedback', 'DRAFT'],
      ]),
    );
    expect(mine).toHaveLength(6); // /team was archived above
  });

  it('refuses to publish a page that still has a "[To fill in" note, then publishes it once finished', async () => {
    const own = (await bySlug('ownership-and-funding'))!;
    await expect(pages.publish(actor, own.key, { draftVersion: own.draftVersion }, client)).rejects.toMatchObject({
      response: {
        code: 'invalid_content',
        message: expect.stringContaining('[To fill in'),
        errors: [{ path: 'body', message: expect.stringContaining('[To fill in') }],
      },
    });
    expect((await bySlug('ownership-and-funding'))!.status).toBe('DRAFT');

    const finished = JSON.parse(
      JSON.stringify(own.draft)
        .replace("[To fill in: the owner's full name and role]", 'A. Owner, director')
        .replace(/\[To fill in: confirm that no investor[^\]]*\]/, 'No investor funds or owns any part of StockVirtue.'),
    );
    const saved = await pages.saveDraft(actor, own.key, { draftVersion: own.draftVersion, content: finished } as never, client);
    await pages.publish(actor, own.key, { draftVersion: saved.draftVersion }, client);
    const live = (await bySlug('ownership-and-funding'))!;
    expect(live.status).toBe('LIVE');
    expect(live.publishedRevisionId).not.toBeNull();
    expect(revalidated.flat()).toEqual(expect.arrayContaining(['custom:ownership-and-funding', 'site-pages']));
  });

  it('publishes a draft with no notes as it is', async () => {
    const ed = (await bySlug('editorial-policy'))!;
    await pages.publish(actor, ed.key, { draftVersion: ed.draftVersion }, client);
    expect((await bySlug('editorial-policy'))!.status).toBe('LIVE');
  });

  it('skips an address already in use (or kept as an old address), and still marks the run', async () => {
    await clean();
    await prisma.siteContent.create({
      data: { key: 'taken-1', kind: 'CUSTOM', status: 'LIVE', slug: 'team', title: 'Taken' },
    });
    await prisma.siteContent.create({
      data: { key: 'taken-2', kind: 'CUSTOM', status: 'DRAFT', slug: 'renamed', previousSlugs: ['ethics-policy'], title: 'Taken' },
    });
    const r = await seeder.run();
    expect(r.skipped).toEqual(['ethics-policy', 'team']);
    expect(r.created).toHaveLength(5);
    expect((await bySlug('team'))!.title).toBe('Taken');
    await prisma.siteContent.deleteMany({ where: { key: { in: ['taken-1', 'taken-2'] } } });
  });
});
