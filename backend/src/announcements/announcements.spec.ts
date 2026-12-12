import { parseIstLocal } from '../learn/academy-forms';
import {
  APP_ANNOUNCEMENTS_KEY,
  type Announcement,
  type AnnouncementInput,
  announcementFromForm,
  announcementStatus,
  appView,
  blankInput,
  httpsUrl,
  parseDoc,
} from './announcements.config';
import {
  AnnouncementsService,
  MissingAnnouncement,
  StaleAnnouncement,
} from './announcements.service';
import {
  announcementFormBody,
  announcementsListBody,
} from '../admin/announcements-views';

const NOW = new Date('2026-12-09T10:00:00.000Z');

function item(over: Partial<Announcement> = {}): Announcement {
  return {
    id: 'a1b2c3d4e5f6',
    version: 1,
    title: 'Markets closed on Christmas',
    body: 'NSE and BSE are shut on 25 Dec.',
    tone: 'info',
    button: null,
    dismissible: true,
    published: true,
    startsAt: null,
    endsAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

/** site_config with its version check, in memory. */
function fakePrisma() {
  const rows = new Map<string, { value: unknown; version: number }>();
  let beforeUpdate: (() => void) | null = null;
  const prisma = {
    siteConfig: {
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) => {
        const row = rows.get(where.key);
        return row
          ? {
              key: where.key,
              value: JSON.parse(JSON.stringify(row.value)),
              version: row.version,
              updatedAt: new Date(),
            }
          : null;
      }),
      create: jest.fn(
        async ({
          data,
        }: {
          data: { key: string; value: unknown; version: number };
        }) => {
          rows.set(data.key, { value: data.value, version: data.version });
          return data;
        },
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { key: string; version: number };
          data: { value: unknown };
        }) => {
          beforeUpdate?.();
          beforeUpdate = null;
          const row = rows.get(where.key);
          if (!row || row.version !== where.version) return { count: 0 };
          rows.set(where.key, { value: data.value, version: row.version + 1 });
          return { count: 1 };
        },
      ),
    },
  };
  return {
    prisma,
    rows,
    /** Runs [fn] once, just before the next write lands. */
    interleave(fn: () => void) {
      beforeUpdate = fn;
    },
  };
}

function input(over: Partial<AnnouncementInput> = {}): AnnouncementInput {
  return { ...blankInput(), title: 'Hello', body: 'World', ...over };
}

describe('parseDoc', () => {
  it('drops bad, duplicate and untitled items and defaults the rest', () => {
    const doc = parseDoc({
      showBonusQuiz: false,
      items: [
        item(),
        item({ title: 'Duplicate id' }),
        { ...item({ id: 'bad' }) },
        { ...item({ id: '000000000001' }), title: '   ' },
        {
          id: '000000000002',
          title: '  Two\nlines  ',
          tone: 'neon',
          version: 'x',
          published: 'yes',
          dismissible: 'no',
          button: { label: 'Go', url: 'http://plain.example.com' },
        },
      ],
    });
    expect(doc.showBonusQuiz).toBe(false);
    expect(doc.items.map((a) => a.id)).toEqual([
      'a1b2c3d4e5f6',
      '000000000002',
    ]);
    const odd = doc.items[1];
    expect(odd.title).toBe('Two lines');
    expect(odd.tone).toBe('info');
    expect(odd.version).toBe(1);
    expect(odd.published).toBe(false);
    // Anything but an explicit false keeps the close button.
    expect(odd.dismissible).toBe(true);
    // Plain http is never a button target.
    expect(odd.button).toBeNull();
  });

  it('reads an empty or broken row as no announcements, quiz shown', () => {
    expect(parseDoc(null)).toEqual({ items: [], showBonusQuiz: true });
    expect(parseDoc('nope')).toEqual({ items: [], showBonusQuiz: true });
  });

  it('keeps in-app and https buttons', () => {
    const doc = parseDoc({
      items: [
        item({ button: { label: 'Open', screen: 'academy' } }),
        item({
          id: '000000000003',
          button: { label: 'Read', url: 'https://stockvirtue.com/news' },
        }),
        item({
          id: '000000000004',
          button: { label: 'Bad', screen: 'casino' } as never,
        }),
      ],
    });
    expect(doc.items.map((a) => a.button)).toEqual([
      { label: 'Open', screen: 'academy' },
      { label: 'Read', url: 'https://stockvirtue.com/news' },
      null,
    ]);
  });
});

describe('httpsUrl', () => {
  it('takes only full https addresses without credentials', () => {
    expect(httpsUrl('https://stockvirtue.com/x?y=1')).toBe(
      'https://stockvirtue.com/x?y=1',
    );
    expect(httpsUrl('http://stockvirtue.com')).toBeNull();
    expect(httpsUrl('javascript:alert(1)')).toBeNull();
    expect(httpsUrl('https://localhost/x')).toBeNull();
    expect(httpsUrl('https://user:pw@stockvirtue.com')).toBeNull();
    expect(httpsUrl('stockvirtue.com')).toBeNull();
  });
});

describe('announcementStatus', () => {
  it('is draft, scheduled, live or ended', () => {
    expect(announcementStatus(item({ published: false }), NOW)).toBe('draft');
    expect(
      announcementStatus(item({ startsAt: '2026-12-09T11:00:00.000Z' }), NOW),
    ).toBe('scheduled');
    expect(
      announcementStatus(item({ endsAt: '2026-12-09T10:00:00.000Z' }), NOW),
    ).toBe('ended');
    expect(
      announcementStatus(
        item({
          startsAt: '2026-12-09T09:00:00.000Z',
          endsAt: '2026-12-09T10:00:01.000Z',
        }),
        NOW,
      ),
    ).toBe('live');
  });
});

describe('appView', () => {
  it('sends only live ones, top three, in order, with the server time', () => {
    const doc = {
      showBonusQuiz: true,
      items: [
        item({ id: '000000000001', title: 'Draft', published: false }),
        item({ id: '000000000002', title: 'One' }),
        item({
          id: '000000000003',
          title: 'Later',
          startsAt: '2026-12-10T00:00:00.000Z',
        }),
        item({ id: '000000000004', title: 'Two', version: 3 }),
        item({ id: '000000000005', title: 'Three' }),
        item({ id: '000000000006', title: 'Four' }),
      ],
    };
    const view = appView(doc, NOW);
    expect(view.serverNow).toBe(NOW.toISOString());
    expect(view.showBonusQuiz).toBe(true);
    expect(view.announcements.map((a) => a.title)).toEqual([
      'One',
      'Two',
      'Three',
    ]);
    expect(view.announcements[1]).toEqual({
      id: '000000000004',
      version: 3,
      title: 'Two',
      body: 'NSE and BSE are shut on 25 Dec.',
      tone: 'info',
      dismissible: true,
      button: null,
      endsAt: null,
    });
    // Nothing the app doesn't need (drafts' existence, admin times).
    expect(Object.keys(view.announcements[0])).not.toContain('published');
  });
});

describe('announcementFromForm', () => {
  const form = (over: Record<string, unknown>) =>
    announcementFromForm(
      { title: 'Title', body: 'Body', published: 'on', ...over },
      parseIstLocal,
    );

  it('reads a full form, times in India time', () => {
    const { input: i, problems } = form({
      tone: 'promo',
      dismissible: 'on',
      buttonLabel: 'Play',
      buttonTarget: 'academy',
      startsAt: '2026-12-10T09:00',
      endsAt: '2026-12-10T18:30',
    });
    expect(problems).toEqual([]);
    expect(i.tone).toBe('promo');
    expect(i.dismissible).toBe(true);
    expect(i.published).toBe(true);
    expect(i.button).toEqual({ label: 'Play', screen: 'academy' });
    expect(i.startsAt?.toISOString()).toBe('2026-12-10T03:30:00.000Z');
    expect(i.endsAt?.toISOString()).toBe('2026-12-10T13:00:00.000Z');
  });

  it('needs a title, and keeps messages short', () => {
    const { problems } = form({ title: ' \n ', body: 'x'.repeat(281) });
    expect(problems.map((p) => p.field)).toEqual(['title', 'body']);
  });

  it('checks the button: text, target and https link', () => {
    expect(form({ buttonLabel: 'Go' }).problems[0].field).toBe('buttonTarget');
    expect(form({ buttonTarget: 'academy' }).problems[0].field).toBe(
      'buttonLabel',
    );
    expect(
      form({
        buttonLabel: 'Go',
        buttonTarget: 'url',
        buttonUrl: 'http://x.com',
      }).problems[0].field,
    ).toBe('buttonUrl');
    expect(
      form({
        buttonLabel: 'Go',
        buttonTarget: 'url',
        buttonUrl: 'https://x.com/a',
      }).input.button,
    ).toEqual({ label: 'Go', url: 'https://x.com/a' });
    // No text and no target: no button, and that's fine.
    const none = form({});
    expect(none.problems).toEqual([]);
    expect(none.input.button).toBeNull();
  });

  it('checks the times', () => {
    expect(form({ startsAt: 'soon' }).problems[0].field).toBe('startsAt');
    expect(
      form({ startsAt: '2026-12-10T10:00', endsAt: '2026-12-10T10:00' })
        .problems[0].field,
    ).toBe('endsAt');
    // Unticked boxes are simply absent from a posted form.
    const plain = announcementFromForm({ title: 'T' }, parseIstLocal);
    expect(plain.input.published).toBe(false);
    expect(plain.input.dismissible).toBe(false);
  });
});

describe('AnnouncementsService', () => {
  function make() {
    const f = fakePrisma();
    const service = new AnnouncementsService(f.prisma as never);
    return { ...f, service };
  }

  it('creates, newest first, and serves the app from a cache a save clears', async () => {
    const { service, prisma } = make();
    expect((await service.current()).items).toEqual([]);
    const a = await service.create(input({ title: 'First' }));
    const b = await service.create(input({ title: 'Second' }));
    expect(a.id).toMatch(/^[0-9a-f]{12}$/);
    expect(a.version).toBe(1);
    const doc = await service.current();
    expect(doc.items.map((x) => x.title)).toEqual(['Second', 'First']);
    expect(b.createdAt).toBe(b.updatedAt);
    const reads = prisma.siteConfig.findUnique.mock.calls.length;
    await service.current();
    expect(prisma.siteConfig.findUnique.mock.calls.length).toBe(reads);
  });

  it('updates over the version seen, and "show again" raises it', async () => {
    const { service } = make();
    const a = await service.create(input());
    await new Promise((r) => setTimeout(r, 2));
    const kept = await service.update(
      a.id,
      input({ title: 'Typo fixed' }),
      a.updatedAt,
      false,
    );
    expect(kept.version).toBe(1);
    expect(kept.createdAt).toBe(a.createdAt);
    await new Promise((r) => setTimeout(r, 2));
    const again = await service.update(
      a.id,
      input({ title: 'New date' }),
      kept.updatedAt,
      true,
    );
    expect(again.version).toBe(2);
    // A form drawn before the last save is refused.
    await expect(
      service.update(a.id, input(), kept.updatedAt, false),
    ).rejects.toBeInstanceOf(StaleAnnouncement);
  });

  it('retries when someone else writes in between, keeping both changes', async () => {
    const { service, interleave, rows } = make();
    const a = await service.create(input({ title: 'Mine' }));
    // Another admin's save lands between this read and this write.
    interleave(() => {
      const row = rows.get(APP_ANNOUNCEMENTS_KEY)!;
      const doc = row.value as { items: Announcement[] };
      rows.set(APP_ANNOUNCEMENTS_KEY, {
        value: { ...doc, showBonusQuiz: false },
        version: row.version + 1,
      });
    });
    await service.setPublished(a.id, false);
    const doc = await service.fresh();
    expect(doc.showBonusQuiz).toBe(false);
    expect(doc.items[0].published).toBe(false);
  });

  it('moves, removes, and says when one is missing', async () => {
    const { service } = make();
    const a = await service.create(input({ title: 'A' }));
    const b = await service.create(input({ title: 'B' }));
    await service.move(a.id, 'up');
    expect((await service.fresh()).items.map((x) => x.title)).toEqual([
      'A',
      'B',
    ]);
    // Already at the top: nothing moves.
    await service.move(a.id, 'up');
    expect((await service.fresh()).items[0].id).toBe(a.id);
    const gone = await service.remove(b.id);
    expect(gone.title).toBe('B');
    await expect(service.remove(b.id)).rejects.toBeInstanceOf(
      MissingAnnouncement,
    );
    await expect(
      service.setPublished('000000000000', true),
    ).rejects.toBeInstanceOf(MissingAnnouncement);
  });
});

describe('admin pages', () => {
  const evil = item({
    title: '<script>alert(1)</script>',
    body: '"quoted" & <b>bold</b>',
    button: { label: '<i>Go</i>', url: 'https://x.com/?a="b"' },
  });

  it('escapes what the admin typed, everywhere', () => {
    const list = announcementsListBody({
      doc: { items: [evil], showBonusQuiz: true },
      now: NOW,
      notice: null,
    });
    const form = announcementFormBody({
      saved: evil,
      values: {
        input: {
          ...blankInput(),
          title: evil.title,
          body: evil.body,
          button: evil.button,
        },
      },
      seen: evil.updatedAt,
      now: NOW,
      problems: [],
      notice: null,
    });
    for (const html of [list, form]) {
      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).not.toContain('<b>bold</b>');
      expect(html).not.toContain('<i>Go</i>');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });

  it('lists each with its status and the bonus quiz switch', () => {
    const html = announcementsListBody({
      doc: {
        showBonusQuiz: false,
        items: [
          item(),
          item({ id: '000000000002', published: false }),
          item({ id: '000000000003', startsAt: '2026-12-31T00:00:00.000Z' }),
          item({ id: '000000000004', endsAt: '2026-12-01T00:00:00.000Z' }),
        ],
      },
      now: NOW,
      notice: null,
    });
    for (const s of ['LIVE', 'DRAFT', 'SCHEDULED', 'ENDED']) {
      expect(html).toContain(`>${s}<`);
    }
    expect(html).toMatch(/name="showBonusQuiz"\s+class/);
    expect(html).toContain('4 announcements · 1 live');
  });

  it('keeps what was typed when the form comes back with problems', () => {
    const html = announcementFormBody({
      saved: null,
      values: {
        input: blankInput(),
        typed: {
          buttonLabel: 'Read',
          buttonTarget: 'url',
          buttonUrl: 'http://not-https.com',
          startsAt: 'tomorrow',
        },
      },
      seen: null,
      now: NOW,
      problems: [{ field: 'buttonUrl', message: 'Button link: https only.' }],
      notice: null,
    });
    expect(html).toContain('value="http://not-https.com"');
    expect(html).toContain('value="tomorrow"');
    expect(html).toContain('<option value="url" selected>');
    expect(html).toContain('Nothing was saved');
  });
});
