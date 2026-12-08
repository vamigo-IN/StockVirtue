// LOCAL TEST FILE (W7 M7.2, addendum §4, §10.1 "legal-doc.spec.ts"): run it, never stage it.
// The seeds' publish behaviour (equal draft → nothing_to_publish, a one-word
// edit publishes) is in site-content.service.spec.ts, which has the fake DB.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEGAL_KEYS, type LegalKey } from './registry';
import { DOC_LIMITS, hookProblems, normalizeDoc, type DocInfo } from './rich/legal-doc';
import { profileFor, schemaFor } from './schemas';
import { newContext, validateContent, type GroupField } from './schemas/fields';
import type { FieldError } from './errors';

const SITE = 'https://stockvirtue.com';
const TODAY = '2026-11-05';

type Node = { type: string; attrs?: Record<string, unknown>; content?: Node[]; text?: string; marks?: Node[] };
interface Seed {
  key: LegalKey;
  content: { seo: unknown; title: string; summary: unknown; body: Node };
}
const seed = (k: LegalKey): Seed => JSON.parse(readFileSync(join(__dirname, 'seed', 'legal', `${k}.json`), 'utf8')) as Seed;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function check(key: LegalKey, content: unknown) {
  const ctx = newContext(SITE, TODAY);
  const value = validateContent(schemaFor('LEGAL', key) as GroupField, content, ctx);
  const info = ctx.docs.get('body') as DocInfo;
  return { value, errors: ctx.errors, hooks: info ? hookProblems(profileFor('LEGAL', key)!, info) : ['no body'] };
}

function doc(profile: Parameters<typeof normalizeDoc>[1], content: Node[]) {
  const errors: FieldError[] = [];
  const out = normalizeDoc({ type: 'doc', content }, profile, SITE, 'body', errors);
  return { ...out, errors };
}

/** Every node of a document (depth first). */
function* nodes(n: Node): Generator<Node> {
  yield n;
  for (const c of n.content ?? []) yield* nodes(c);
}
const p = (text: string): Node => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h2 = (text: string, anchor: string, extra: Node[] = []): Node => ({
  type: 'heading',
  attrs: { level: 2, anchor },
  content: [{ type: 'text', text }, ...extra],
});

describe('legal documents (W7 §4, §10.1)', () => {
  describe('the seeds', () => {
    it.each(LEGAL_KEYS)('%s passes its profile, its hooks and its head limits as a draft save, already normalised', (key) => {
      const s = seed(key);
      const r = check(key, s.content);
      expect(r.errors).toEqual([]);
      expect(r.hooks).toEqual([]);
      expect(r.value).toEqual(s.content);
    });
  });

  describe('hooks a publish must keep (§4.4) → missing_hook', () => {
    it('privacy: the #cookies section missing, or twice', () => {
      const none = clone(seed('privacy'));
      for (const n of nodes(none.content.body)) if (n.type === 'heading' && n.attrs?.anchor === 'cookies') n.attrs.anchor = 'cookie-choices';
      expect(check('privacy', none.content).hooks.join(' ')).toMatch(/"cookies"/);

      const twice = clone(seed('privacy'));
      const head = twice.content.body.content!.find((n) => n.type === 'heading' && n.attrs?.anchor !== 'cookies')!;
      head.attrs!.anchor = 'cookies';
      const r = check('privacy', twice.content);
      // refused either way: a second "cookies" anchor is also a duplicate link name
      expect(r.errors.length + r.hooks.length).toBeGreaterThan(0);
    });

    it('privacy: one table only', () => {
      const s = clone(seed('privacy'));
      const i = s.content.body.content!.findIndex((n) => n.type === 'table');
      s.content.body.content!.splice(i, 1);
      expect(check('privacy', s.content).hooks.join(' ')).toMatch(/two tables/);
    });

    it('privacy: no link to the Hindi notice', () => {
      const s = clone(seed('privacy'));
      for (const n of nodes(s.content.body)) {
        if (n.type === 'text' && n.marks?.some((m) => m.type === 'link' && m.attrs?.href === '/privacy/hi')) {
          n.marks = n.marks.filter((m) => m.type !== 'link');
        }
      }
      expect(check('privacy', s.content).hooks.join(' ')).toMatch(/Hindi notice/);
    });

    it('privacy and privacy-hi: no notice.version', () => {
      for (const key of ['privacy', 'privacy-hi'] as const) {
        const s = clone(seed(key));
        for (const n of nodes(s.content.body)) {
          if (n.content) n.content = n.content.filter((c) => !(c.type === 'token' && c.attrs?.name === 'notice.version'));
        }
        expect(check(key, s.content).hooks.join(' ')).toMatch(/version/);
      }
    });

    it('privacy-requests: two request forms', () => {
      const s = clone(seed('privacy-requests'));
      const form = s.content.body.content!.find((n) => n.type === 'requestForm')!;
      s.content.body.content!.push(clone(form));
      expect(check('privacy-requests', s.content).hooks.join(' ')).toMatch(/one request form/);
    });

    it('terms: no link to the privacy notice', () => {
      const s = clone(seed('terms'));
      for (const n of nodes(s.content.body)) {
        if (n.type === 'text' && n.marks) n.marks = n.marks.filter((m) => !(m.type === 'link' && m.attrs?.href === '/privacy'));
      }
      expect(check('terms', s.content).hooks.join(' ')).toMatch(/\/privacy/);
    });
  });

  describe('the document rules', () => {
    it('anchors: unique, well formed, not reserved; "cookies" only where the profile requires it', () => {
      expect(doc('terms', [h2('One', 'one'), h2('Two', 'one')]).errors.map((e) => e.message).join(' ')).toMatch(/used twice/);
      expect(doc('terms', [h2('One', 'Bad Anchor')]).errors.length).toBeGreaterThan(0);
      for (const reserved of ['main', 'cookies', 'sv-public', 'pr-email', 'section-x', 'legal-toc-title']) {
        expect({ reserved, n: doc('terms', [h2('One', reserved)]).errors.length }).toEqual({ reserved, n: 1 });
      }
      expect(doc('privacy-en', [h2('Cookies', 'cookies')]).errors).toEqual([]);
      expect(doc('privacy-hi', [h2('कुकीज़', 'cookies')]).errors).toEqual([]);
      // a level-2 heading needs an anchor; level 1 is the page title
      expect(doc('terms', [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'One' }] }]).errors.length).toBe(1);
      expect(doc('terms', [{ type: 'heading', attrs: { level: 1, anchor: 'one' }, content: [{ type: 'text', text: 'One' }] }]).errors.map((e) => e.message).join(' ')).toMatch(/level 2 or 3/);
    });

    it('a token inside a heading is accepted; a link inside a heading is refused', () => {
      const withToken = doc('terms', [h2('About ', 'about', [{ type: 'token', attrs: { name: 'site.name' } }])]);
      expect(withToken.errors).toEqual([]);
      const withLink = doc('terms', [
        { type: 'heading', attrs: { level: 2, anchor: 'about' }, content: [{ type: 'text', text: 'About', marks: [{ type: 'link', attrs: { href: '/faq' } }] }] },
      ]);
      expect(withLink.errors.length).toBeGreaterThan(0);
    });

    it('only the allowed nodes: no image, cookie button or request form outside their profiles', () => {
      const placed = (n: Node) => doc('terms', [p('Intro.'), n]).errors.map((e) => e.message).join(' ');
      expect(placed({ type: 'requestForm' })).toMatch(/can’t be placed/);
      expect(placed({ type: 'image', attrs: { mediaId: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', alt: 'A picture' } })).toMatch(/can’t be placed/);
      expect(placed({ type: 'codeBlock', content: [{ type: 'text', text: 'x' }] })).toMatch(/can’t be placed/);
      expect(placed({ type: 'cookieSettings' })).toMatch(/can’t be placed/);
      expect(doc('requests', [{ type: 'requestForm' }]).errors).toEqual([]);
    });

    it('tables: a header row first, body rows after, the same number of cells, limits', () => {
      const cell = (type: string, text: string): Node => ({ type, content: [p(text)] });
      const row = (type: string, ...texts: string[]): Node => ({ type: 'tableRow', content: texts.map((t) => cell(type, t)) });
      const table = (rows: Node[]): Node => ({ type: 'table', attrs: { caption: 'What we keep' }, content: rows });
      expect(doc('terms', [table([row('tableHeader', 'A', 'B'), row('tableCell', '1', '2')])]).errors).toEqual([]);
      // the first row holds the column names; only it does
      expect(doc('terms', [table([row('tableCell', 'A', 'B'), row('tableCell', '1', '2')])]).errors.length).toBeGreaterThan(0);
      expect(doc('terms', [table([row('tableHeader', 'A', 'B'), row('tableHeader', '1', '2')])]).errors.length).toBeGreaterThan(0);
      // a header row alone, and rows of different widths
      expect(doc('terms', [table([row('tableHeader', 'A', 'B')])]).errors.length).toBeGreaterThan(0);
      expect(doc('terms', [table([row('tableHeader', 'A', 'B'), row('tableCell', '1')])]).errors.length).toBeGreaterThan(0);
      // too many columns
      const wide = Array.from({ length: DOC_LIMITS.tableColumns + 1 }, (_, i) => `C${i}`);
      expect(doc('terms', [table([row('tableHeader', ...wide), row('tableCell', ...wide)])]).errors.length).toBeGreaterThan(0);
    });

    it('at most the section-heading limit', () => {
      const many = Array.from({ length: DOC_LIMITS.h2 + 1 }, (_, i) => h2(`Part ${i}`, `part-${i}`));
      expect(doc('terms', many).errors.map((e) => e.message).join(' ')).toMatch(/at most/);
    });
  });
});
