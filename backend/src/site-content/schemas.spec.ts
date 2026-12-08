// LOCAL TEST FILE (W7 M7.2, addendum §10.1 "schemas.spec.ts"): run it, never stage it.
import { DESIGNED_KEYS, SHARED_KEYS } from './registry';
import { checkHref } from './rich/href';
import { schemaFor } from './schemas';
import { newContext, validateContent, type Field, type GroupField, type ValidationContext } from './schemas/fields';
import { WONT_DO } from './schemas/pages';
import { RESERVED_ID_PREFIXES, RESERVED_IDS } from './schemas/reserved-ids';
import { SiteContentService } from './site-content.service';

const SITE = 'https://stockvirtue.com';
const TODAY = '2026-11-05';
const ctx = (lenient = false) => newContext(SITE, TODAY, lenient);
const MEDIA = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';

/** The web's built-in "What it won't do" (web/src/content/site/wont-do.ts, copied 5 Nov 2026). */
const WONT_DO_DEFAULT = {
  heading: "What it won't do",
  intro: 'StockVirtue is a simulator, and it has limits worth knowing before you start.',
  items: [
    { id: 'no-real-orders', lead: 'It never places a real order.', body: { value: 'Nothing you do in the app reaches an exchange or a broker, and no real money moves.', facts: ['F42'], fallback: null } },
    { id: 'simpler-fills', lead: 'Fills are simpler than on the exchange.', body: { value: 'No orders queue ahead of yours, so big orders fill more easily than for real.', facts: ['F23'], fallback: null } },
    { id: 'commodities-by-unit', lead: 'Commodities trade by the unit.', body: { value: 'Many MCX lots cost more than your ₹10 lakh, so you buy single units at full price.', facts: ['F7', 'F1'], fallback: null } },
    { id: 'android-only', lead: "It's on Android only for now.", body: { value: 'An iPhone version is planned, with no date yet.', facts: ['F15'], fallback: null } },
    { id: 'no-advice', lead: "It doesn't tell you what to buy.", body: { value: 'Nothing in the app or on this site is investment advice.', facts: [], fallback: null } },
  ],
  moreLabel: 'Why these limits',
};

/**
 * A minimal valid value for a field (the web defaults of the designed pages
 * are W1's and W2's, not written yet): the shortest text, the fewest items,
 * unique ids, optional groups left out.
 */
function sample(f: Field, index: number, seq: { n: number }): unknown {
  const words = (n: number) => {
    let s = 'Plain words';
    while (s.length < n) s += ' and more';
    return s.slice(0, Math.max(n, 1)).trimEnd().padEnd(Math.max(n, 1), 'x');
  };
  switch (f.kind) {
    case 'line':
      if (f.pattern) return '24';
      return words(f.len[0]);
    case 'text':
      return words(f.len[0]);
    case 'inline':
      return [{ type: 'text', text: words(f.len[0]) }];
    case 'paras':
      return Array.from({ length: Math.max(f.count[0], 1) }, () => [{ type: 'text', text: words(f.len[0]) }]);
    case 'fact': {
      const v = f.of === 'inline' ? [{ type: 'text', text: words(f.len[0]) }] : words(f.len[0]);
      return { value: v, facts: [], fallback: null };
    }
    case 'screen':
      return null;
    case 'photo':
      return { mediaId: MEDIA, alt: 'A photo of the team' };
    case 'id':
      if (f.fixed) return f.fixed[index];
      seq.n += 1;
      return `item-${seq.n}`;
    case 'list':
      return Array.from({ length: Math.max(f.count[0], f.count[1] >= 1 ? 1 : 0) }, (_, i) => sample(f.of, i, seq));
    case 'group': {
      if (f.optional) return null;
      const o: Record<string, unknown> = {};
      for (const [k, child] of Object.entries(f.fields)) o[k] = sample(child, index, seq);
      return o;
    }
    case 'month':
      return '2026-11';
    case 'number':
      return f.range[0];
    case 'boolean':
      return f.default;
    case 'menuLink':
      seq.n += 1;
      return { id: `link-${seq.n}`, label: 'News', target: { type: 'path', path: '/news' } };
    case 'doc':
      return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Text of the page.' }] }] };
  }
}

/** The fixture for a designed item, with the cross-field minimums the generic sample can't know. */
function fixtureFor(key: string): Record<string, unknown> {
  const schema = schemaFor(key === 'wont-do' ? 'SHARED' : 'DESIGNED', key) as GroupField;
  const v = sample(schema, 0, { n: 0 }) as Record<string, unknown>;
  if (key === 'faq') {
    // 4–24 questions in all.
    const groups = v.groups as { items: unknown[] }[];
    const item = groups[0].items[0] as Record<string, unknown>;
    groups[0].items = [1, 2, 3, 4].map((n) => ({ ...item, id: `question-${n}` }));
  }
  if (key === 'features') {
    // six fixed chapters, in order, each with its own item ids (unique on the page)
    const of = (schema.fields.chapters as { of: Field }).of;
    const seq = { n: 100 };
    v.chapters = [0, 1, 2, 3, 4, 5].map((i) => sample(of, i, seq));
  }
  return v;
}

const run = (schema: GroupField, input: unknown, lenient = false): { value: Record<string, unknown>; ctx: ValidationContext } => {
  const c = ctx(lenient);
  const value = validateContent(schema, input, c);
  return { value, ctx: c };
};
const paths = (c: ValidationContext) => c.errors.map((e) => e.path);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('site-content schemas (W7 §3, §10.1)', () => {
  it('accepts the web default of "What it won\'t do" unchanged', () => {
    const { value, ctx: c } = run(WONT_DO, WONT_DO_DEFAULT);
    expect(c.errors).toEqual([]);
    expect(value).toEqual(WONT_DO_DEFAULT);
  });

  it.each([...DESIGNED_KEYS, ...SHARED_KEYS])('accepts a minimal valid %s', (key) => {
    const schema = schemaFor(key === 'wont-do' ? 'SHARED' : 'DESIGNED', key) as GroupField;
    const { ctx: c } = run(schema, fixtureFor(key));
    expect(c.errors).toEqual([]);
  });

  it('accepts a minimal custom page', () => {
    const { ctx: c } = run(schemaFor('CUSTOM', 'any') as GroupField, {
      title: 'Refund policy',
      intro: '',
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We refund nothing: the app is free.' }] }] },
      seo: { title: '', description: '', noindex: false },
      showUpdated: true,
    });
    expect(c.errors).toEqual([]);
  });

  it('refuses text that is too long or too short, with the field path', () => {
    const long = clone(WONT_DO_DEFAULT);
    long.heading = 'x'.repeat(200);
    expect(paths(run(WONT_DO, long).ctx)).toContain('heading');
    const short = clone(WONT_DO_DEFAULT);
    short.items[0].lead = 'No';
    expect(paths(run(WONT_DO, short).ctx)).toContain('items[0].lead');
  });

  it('refuses a list with too few or too many items', () => {
    const few = clone(WONT_DO_DEFAULT);
    few.items = few.items.slice(0, 1);
    expect(paths(run(WONT_DO, few).ctx)).toContain('items');
    const many = clone(WONT_DO_DEFAULT);
    for (let i = 0; i < 20; i++) many.items.push({ ...many.items[0], id: `extra-${i}` });
    expect(paths(run(WONT_DO, many).ctx)).toContain('items');
  });

  it('refuses duplicate and malformed ids', () => {
    const dup = clone(WONT_DO_DEFAULT);
    dup.items[1].id = dup.items[0].id;
    expect(paths(run(WONT_DO, dup).ctx)).toContain('items[1].id');
    for (const bad of ['Upper', 'two  words', 'trailing-', '-leading', 'double--hyphen', 'x'.repeat(61), '']) {
      const m = clone(WONT_DO_DEFAULT);
      m.items[0].id = bad;
      expect(paths(run(WONT_DO, m).ctx)).toContain('items[0].id');
    }
  });

  it('refuses every reserved id and prefix with a field error', () => {
    const reserved = [...RESERVED_IDS, ...RESERVED_ID_PREFIXES.map((p) => `${p}x`), 'sv-public', 'pr-email', 'section-x'];
    for (const r of reserved) {
      const m = clone(WONT_DO_DEFAULT);
      m.items[2].id = r;
      const c = run(WONT_DO, m).ctx;
      expect({ id: r, paths: paths(c) }).toEqual({ id: r, paths: ['items[2].id'] });
    }
  });

  it('refuses unknown tokens, and tokens a field does not allow', () => {
    const custom = schemaFor('CUSTOM', 'any') as GroupField;
    const page = (inline: unknown[]) => ({
      title: 'Refund policy',
      body: { type: 'doc', content: [{ type: 'paragraph', content: inline }] },
      seo: { title: '', description: '', noindex: false },
      showUpdated: true,
    });
    const unknown = run(custom, page([{ type: 'text', text: 'Hi ' }, { type: 'token', attrs: { name: 'nope.value' } }]));
    expect(unknown.ctx.errors.length).toBeGreaterThan(0);
    // notice.version belongs to the two privacy notices only
    const notAllowed = run(custom, page([{ type: 'text', text: 'Version ' }, { type: 'token', attrs: { name: 'notice.version' } }]));
    expect(notAllowed.ctx.errors.length).toBeGreaterThan(0);
    // the wont-do lead takes no token at all
    const m = clone(WONT_DO_DEFAULT) as unknown as { items: { body: { value: unknown } }[] };
    m.items[0].body.value = [{ type: 'token', attrs: { name: 'site.name' } }];
    expect(run(WONT_DO, m).ctx.errors.length).toBeGreaterThan(0);
  });

  it('refuses a screenshot without the "no personal data" tick', () => {
    const home = schemaFor('DESIGNED', 'home') as GroupField;
    const v = fixtureFor('home');
    const shot = { mediaId: MEDIA, alt: 'The markets screen of the app', captured: '2026-11-01', theme: 'light', noPersonalData: false };
    // the first screen slot in the home schema
    const slot = findScreenPath(home);
    expect(slot).not.toBeNull();
    setAt(v, slot as string, shot);
    const c = run(home, v).ctx;
    expect(paths(c)).toContain(`${slot}.noPersonalData`);
    setAt(v, slot as string, { ...shot, noPersonalData: true, captured: '2026-11-06' });
    expect(paths(run(home, v).ctx)).toContain(`${slot}.captured`);
  });

  describe('links (the site-content href rule, §3.1)', () => {
    const refused = [
      'javascript:alert(1)',
      '//evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      '/\r\n/evil.example',
      'https://stockvirtue.com/x',
      'https://www.stockvirtue.com/x',
      '/a/..//evil.example',
      'data:text/html,hi',
    ];
    const accepted = ['/privacy/hi', '/news/feed.xml#x', 'mailto:a@b.in', 'https://www.sebi.gov.in/legal/regulations.html', '/%09/x'];
    it.each(refused)('refuses %j', (href) => {
      expect(checkHref(href, SITE).ok).toBe(false);
    });
    it.each(accepted)('accepts %j', (href) => {
      expect(checkHref(href, SITE).ok).toBe(true);
    });
    it('refuses a bad link inside content with the field path', () => {
      const custom = schemaFor('CUSTOM', 'any') as GroupField;
      const c = run(custom, {
        title: 'Refund policy',
        body: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: '//evil.example' } }] }] }],
        },
        seo: { title: '', description: '', noindex: false },
        showUpdated: true,
      }).ctx;
      expect(c.errors.length).toBeGreaterThan(0);
      expect(c.errors[0].path.startsWith('body')).toBe(true);
    });
  });

  it('drops unknown keys', () => {
    const v = { ...clone(WONT_DO_DEFAULT), extra: 'x', items: WONT_DO_DEFAULT.items.map((i) => ({ ...i, colour: 'red' })) };
    const { value, ctx: c } = run(WONT_DO, v);
    expect(c.errors).toEqual([]);
    expect(value).not.toHaveProperty('extra');
    expect((value.items as Record<string, unknown>[])[0]).not.toHaveProperty('colour');
  });

  describe('through the service check', () => {
    const svc = new SiteContentService(
      {} as never,
      {} as never,
      {} as never,
      { siteUrl: () => SITE } as never,
      { readyIds: async () => new Set<string>() } as never,
    );

    it('refuses a document over 90 KB (UTF-8, Hindi) with 400 too_large', async () => {
      const para = 'यह गोपनीयता सूचना बताती है कि हम कौन सा व्यक्तिगत डेटा एकत्र करते हैं। ';
      const big = {
        title: 'बड़ा पन्ना',
        body: {
          type: 'doc',
          content: Array.from({ length: 300 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: para.repeat(3) }] })),
        },
        seo: { title: '', description: '', noindex: false },
        showUpdated: true,
      };
      expect(Buffer.byteLength(JSON.stringify(big), 'utf8')).toBeGreaterThan(90 * 1024);
      await expect(svc.check('CUSTOM', 'any', big)).rejects.toMatchObject({ status: 400, response: { code: 'too_large' } });
    });

    it('refuses an image that is not READY in the media library', async () => {
      const home = schemaFor('DESIGNED', 'home') as GroupField;
      const v = fixtureFor('home');
      const slot = findScreenPath(home) as string;
      setAt(v, slot, { mediaId: MEDIA, alt: 'The markets screen of the app', captured: '2026-11-01', theme: 'light', noPersonalData: true });
      await expect(svc.check('DESIGNED', 'home', v)).rejects.toMatchObject({
        status: 400,
        response: { code: 'invalid_content', errors: [{ path: `${slot}.mediaId` }] },
      });
    });
  });
});

/* ── helpers ─────────────────────────────────────────────────────────────── */

function findScreenPath(schema: GroupField, base = ''): string | null {
  for (const [k, f] of Object.entries(schema.fields)) {
    const p = base ? `${base}.${k}` : k;
    if (f.kind === 'screen') return p;
    if (f.kind === 'group') {
      const r = findScreenPath(f, p);
      if (r) return r;
    }
  }
  return null;
}

function setAt(obj: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.');
  let cur = obj;
  for (const part of parts.slice(0, -1)) cur = cur[part] as Record<string, unknown>;
  cur[parts[parts.length - 1]] = value;
}
