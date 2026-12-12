// Local only (never committed): the seeded publisher drafts pass the custom
// page rules, link only to pages that exist, and the "[To fill in" guard.
import { CUSTOM } from './schemas/pages';
import { newContext, validateContent } from './schemas/fields';
import { slugProblem } from './schemas/reserved-ids';
import { PUBLISHER_DRAFTS } from './seed/publisher-pages';
import { TO_FILL_IN, unfinishedPath } from './unfinished';

const SITE = 'https://stockvirtue.com';

function links(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => links(n, out));
  else if (node && typeof node === 'object') {
    const n = node as { marks?: { type: string; attrs?: { href?: string } }[] };
    for (const m of n.marks ?? []) if (m.type === 'link' && m.attrs?.href) out.push(m.attrs.href);
    Object.values(node).forEach((v) => links(v, out));
  }
  return out;
}

describe('publisher policy drafts', () => {
  it('are seven pages with free, valid, distinct addresses', () => {
    const slugs = PUBLISHER_DRAFTS.map((d) => d.slug);
    expect(slugs).toEqual([
      'editorial-policy',
      'corrections-policy',
      'ethics-policy',
      'fact-checking-policy',
      'ownership-and-funding',
      'team',
      'reader-feedback',
    ]);
    for (const s of slugs) expect(slugProblem(s)).toBeNull();
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it.each(PUBLISHER_DRAFTS.map((d) => [d.slug, d] as const))('%s passes the custom page rules unchanged', (_slug, d) => {
    const ctx = newContext(SITE, '2026-12-12');
    const value = validateContent(CUSTOM, d.content, ctx);
    expect(ctx.errors).toEqual([]);
    // Nothing is dropped or rewritten by the normaliser: what we wrote is what is stored.
    expect(JSON.parse(JSON.stringify(value))).toEqual(JSON.parse(JSON.stringify(d.content)));
    expect(d.content.seo.description.length).toBeGreaterThanOrEqual(50);
    expect(d.content.seo.description.length).toBeLessThanOrEqual(160);
  });

  it('link only to the drafts themselves and pages the site has', () => {
    const known = new Set([
      ...PUBLISHER_DRAFTS.map((d) => `/${d.slug}`),
      '/contact',
      '/about#the-company',
      '/disclaimer',
      '/privacy/requests',
    ]);
    const all = PUBLISHER_DRAFTS.flatMap((d) => links(d.content.body));
    expect(all.length).toBeGreaterThan(10);
    for (const href of all) expect(known.has(href)).toBe(true);
  });

  it('leave "[To fill in" notes only where the owner must supply facts', () => {
    const open = PUBLISHER_DRAFTS.filter((d) => unfinishedPath(d.content) !== null).map((d) => d.slug);
    expect(open).toEqual(['ownership-and-funding', 'team']);
    for (const d of PUBLISHER_DRAFTS) {
      expect(JSON.stringify(d.content).split(TO_FILL_IN).length - 1).toBe(
        { 'ownership-and-funding': 2, team: 2 }[d.slug] ?? 0,
      );
    }
  });

  it('names the first field that still has a note', () => {
    expect(unfinishedPath({ title: 'A', intro: 'x [To fill in: y]' })).toBe('intro');
    expect(unfinishedPath({ title: 'A', seo: { title: '', description: '[To fill in: d]' } })).toBe('seo.description');
    expect(
      unfinishedPath({
        title: 'A',
        body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '[To fill in: n]' }] }] },
      }),
    ).toBe('body');
    expect(unfinishedPath({ list: ['a', '[To fill in: b]'] })).toBe('list[1]');
    expect(unfinishedPath({ title: 'To fill in later', body: { type: 'doc', content: [] } })).toBeNull();
  });
});
