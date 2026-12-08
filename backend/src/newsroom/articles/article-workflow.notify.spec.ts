/* eslint-disable @typescript-eslint/require-await */
// ^ the fakes mirror async APIs.
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { NewsStatus, NotificationCampaignKind, Prisma } from '@prisma/client';
import { SYSTEM_ROLES } from '../../rbac/rbac.catalog';
import { StaffPrincipal } from '../../staff/staff-request';
import { GRACE_MS } from '../push/push-rules';
import { ArticleWorkflowService } from './article-workflow.service';

// J1 (6 Nov 2026): "Send a notification when published" and "Send
// notification now" in the article workspace (portal Placement card).

function staff(role: string, extra: string[] = []): StaffPrincipal {
  const def = SYSTEM_ROLES.find((r) => r.key === role);
  if (!def) throw new Error(role);
  return {
    sessionId: 's',
    staffId: `${role}-id`,
    userId: `${role}-user`,
    email: `${role.toLowerCase()}@sv.test`,
    displayName: role,
    roles: [role],
    permissions: new Set<string>([...def.permissions, ...extra]),
    ip: null,
    userAgent: null,
  };
}
const chief = staff('MANAGING_EDITOR');
const editor = staff('EDITOR');
const writer = staff('CONTENT_WRITER');
const client = { ip: '127.0.0.1', userAgent: 'jest' };
const H = 3600_000;

interface Row {
  id: string;
  status: NewsStatus;
  title: string;
  createdById: string | null;
  isBreaking: boolean;
  notifyOnPublish: boolean;
  publishedAt: Date | null;
  firstPublishedAt: Date | null;
  retractedAt: Date | null;
  updatedAt: Date;
  assignments: { assigneeId: string; role: string; status: string }[];
  campaigns: NotificationCampaignKind[];
}

const EDITED = new Date('2026-11-06T08:00:00.000Z');

function setup(over: Partial<Row> = {}) {
  const row: Row = {
    id: 'a1',
    status: NewsStatus.DRAFT,
    title: 'Sensex ends 600 points higher',
    createdById: 'CONTENT_WRITER-id',
    isBreaking: false,
    notifyOnPublish: false,
    publishedAt: null,
    firstPublishedAt: null,
    retractedAt: null,
    updatedAt: EDITED,
    assignments: [],
    campaigns: [],
    ...over,
  };
  /** Every write to the story itself. */
  const updates: Partial<Row>[] = [];
  const created: Prisma.NotificationCampaignUncheckedCreateInput[] = [];
  const audits: Record<string, unknown>[] = [];
  let raceOnCreate = false;
  const prisma = {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(prisma),
    newsArticle: {
      findUnique: async () => ({
        ...row,
        pushCampaigns: row.campaigns
          .filter((k) => k === 'BREAKING' || k === 'EDITORS_PICK')
          .map((_, i) => ({ id: `c${i}` })),
      }),
      update: async ({ data }: { data: Partial<Row> }) => {
        updates.push(data);
        return Object.assign(row, data);
      },
    },
    notificationCampaign: {
      create: async ({
        data,
      }: {
        data: Prisma.NotificationCampaignUncheckedCreateInput;
      }) => {
        if (raceOnCreate) {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
            code: 'P2002',
            clientVersion: 'fake',
          });
        }
        created.push(data);
        row.campaigns.push(data.kind);
        return { id: `new-${created.length}` };
      },
    },
  };
  const audit = { record: async (e: Record<string, unknown>) => void audits.push(e) };
  const articles = { get: async () => ({ id: row.id, notifyOnPublish: row.notifyOnPublish }) };
  const svc = new ArticleWorkflowService(
    prisma as never,
    audit as never,
    articles as never,
    {} as never,
    {} as never,
  );
  return {
    svc,
    row,
    created,
    audits,
    updates,
    race: () => {
      raceOnCreate = true;
    },
  };
}
const live = (over: Partial<Row> = {}): Partial<Row> => ({
  status: NewsStatus.PUBLISHED,
  publishedAt: new Date(Date.now() - H),
  firstPublishedAt: new Date(Date.now() - H),
  ...over,
});

describe('notifications from the article workspace', () => {
  it('lets only staff who may publish and place stories use them', async () => {
    const t = setup(live());
    await expect(t.svc.setNotify(writer, 'a1', true, client)).rejects.toThrow(
      // A writer reads their own story, but may not notify readers about it.
      ForbiddenException,
    );
    await expect(t.svc.notifyNow(writer, 'a1', client)).rejects.toThrow(
      ForbiddenException,
    );
    // news.feature without news.publish (a custom role) isn't enough.
    const placer = staff('SEO_MANAGER', ['news.feature']);
    await expect(t.svc.notifyNow(placer, 'a1', client)).rejects.toThrow(
      'needs news.publish and news.feature',
    );
    expect(t.created).toHaveLength(0);
    await t.svc.notifyNow(editor, 'a1', client);
    expect(t.created).toHaveLength(1);
  });

  it('keeps the switch on a story before it goes live, with an audit row', async () => {
    const t = setup({ status: NewsStatus.SCHEDULED });
    await t.svc.setNotify(chief, 'a1', true, client);
    expect(t.row.notifyOnPublish).toBe(true);
    // Not an edit: the story keeps its updated time (readers' "Updated").
    expect(t.updates).toEqual([{ notifyOnPublish: true, updatedAt: EDITED }]);
    expect(t.created).toHaveLength(0);
    expect(t.audits).toEqual([
      expect.objectContaining({
        actor: { userId: chief.userId, email: chief.email },
        action: 'news.article.notify_on_publish',
        entityId: 'a1',
        before: { notifyOnPublish: false },
        after: { notifyOnPublish: true },
        ip: '127.0.0.1',
      }),
    ]);
    // Off again any time.
    await t.svc.setNotify(chief, 'a1', false, client);
    expect(t.row.notifyOnPublish).toBe(false);
  });

  it('asks for Send notification now (which the portal confirms) once a story is live', async () => {
    const t = setup(live());
    await expect(t.svc.setNotify(chief, 'a1', true, client)).rejects.toThrow(
      'Use Send notification now',
    );
    expect(t.row.notifyOnPublish).toBe(false);
  });

  it('queues one editor’s notification for a live story, with a staff audit entry', async () => {
    const t = setup(live());
    const before = Date.now();
    await t.svc.notifyNow(chief, 'a1', client);
    expect(t.created).toHaveLength(1);
    const c = t.created[0];
    expect(c).toMatchObject({
      kind: NotificationCampaignKind.EDITORS_PICK,
      dedupeKey: 'article:a1:editors-pick',
      articleId: 'a1',
      title: 'Editors’ pick',
      body: 'Sensex ends 600 points higher',
    });
    // Live for an hour: due straight away (the sweep sends it within 30 s).
    expect((c.scheduledAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((c.scheduledAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
    // The campaign is the record: the live story isn't written, so readers
    // never see an "Updated" time because of it.
    expect(t.updates).toHaveLength(0);
    expect(t.row.updatedAt).toBe(EDITED);
    expect(t.audits).toEqual([
      expect.objectContaining({
        actor: { userId: chief.userId, email: chief.email },
        action: 'news.article.notify',
        entityType: 'NewsArticle',
        entityId: 'a1',
        after: { campaignId: 'new-1', kind: 'EDITORS_PICK' },
        meta: expect.objectContaining({
          when: 'now',
          title: 'Sensex ends 600 points higher',
        }),
      }),
    ]);
    // Once per story, ever.
    await expect(t.svc.notifyNow(chief, 'a1', client)).rejects.toThrow(
      ConflictException,
    );
    await expect(t.svc.setNotify(chief, 'a1', true, client)).rejects.toThrow(
      'already sent its notification',
    );
    expect(t.created).toHaveLength(1);
  });

  it('never adds one to a breaking alert', async () => {
    // Breaking news already went out.
    const sent = setup(live({ isBreaking: true, campaigns: ['BREAKING'] }));
    await expect(sent.svc.notifyNow(chief, 'a1', client)).rejects.toThrow(
      'already sent its notification',
    );
    // Breaking, and its alert is still due (the sweep sends it).
    const due = setup(live({ isBreaking: true }));
    await expect(due.svc.notifyNow(chief, 'a1', client)).rejects.toThrow(
      'breaking news',
    );
    // Marked breaking 4 hours after it went out: no breaking alert will go,
    // so the editor may still send one.
    const late = setup(
      live({
        isBreaking: true,
        publishedAt: new Date(Date.now() - 4 * H),
        firstPublishedAt: new Date(Date.now() - 4 * H),
      }),
    );
    await late.svc.notifyNow(chief, 'a1', client);
    expect(late.created).toHaveLength(1);
    // A followed-stock push doesn't count: it went only to followers.
    const stocks = setup(live({ campaigns: ['FOLLOWED_STOCKS'] }));
    await stocks.svc.notifyNow(chief, 'a1', client);
    expect(stocks.created).toHaveLength(1);
  });

  it('is only for live stories, within 24 hours of first going out', async () => {
    await expect(setup().svc.notifyNow(chief, 'a1', client)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      setup(live({ retractedAt: new Date() })).svc.notifyNow(chief, 'a1', client),
    ).rejects.toThrow('Retracted stories');
    await expect(
      setup(
        live({ firstPublishedAt: new Date(Date.now() - 25 * H) }),
      ).svc.notifyNow(chief, 'a1', client),
    ).rejects.toThrow('within 24 hours');
  });

  it('waits out the 30-second grace for a story that only just went live', async () => {
    const at = new Date(Date.now() - 10_000);
    const t = setup(live({ publishedAt: at, firstPublishedAt: at }));
    await t.svc.notifyNow(chief, 'a1', client);
    expect(t.created[0].scheduledAt).toEqual(new Date(at.getTime() + GRACE_MS));
  });

  it('says so when the worker queued it first', async () => {
    const t = setup(live());
    t.race();
    await expect(t.svc.notifyNow(chief, 'a1', client)).rejects.toThrow(
      'already on its way',
    );
    expect(t.audits).toHaveLength(0);
  });
});
