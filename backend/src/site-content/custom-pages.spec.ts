// LOCAL TEST FILE (W7 M7.2, addendum §3.12, Appendix A, §10.1 "custom-pages.spec.ts"):
// run it, never stage it. The database cases (uniqueness across previousSlugs,
// rename → redirect, archive frees the slug, page_in_menu) are in
// site-content.service.spec.ts, which has the fake database.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ID_PATTERN, isReservedSlug, RESERVED_SLUGS, SLUG_MAX_LENGTH, SLUG_MIN_LENGTH, slugProblem } from './schemas/reserved-ids';

describe('custom page addresses (W7 §3.12, Appendix A)', () => {
  it.each(['refund-policy', 'careers', 'a1', 'x'.repeat(SLUG_MAX_LENGTH), 'press-kit-2027'])('accepts %j', (slug) => {
    expect(slugProblem(slug)).toBeNull();
  });

  it.each(['', 'a', 'x'.repeat(SLUG_MAX_LENGTH + 1), 'Refund', 'two words', '-a', 'a-', 'a--b', 'a_b', 'a/b', 'a.b', 'ünï'])(
    'refuses the malformed %j',
    (slug) => {
      expect(slugProblem(slug)?.code).toBe('invalid');
    },
  );

  it('refuses a value that is not a string', () => {
    expect(slugProblem(42)?.code).toBe('invalid');
    expect(slugProblem(null)?.code).toBe('invalid');
  });

  it('refuses every reserved word (as reserved when it is otherwise well formed)', () => {
    for (const slug of RESERVED_SLUGS) {
      const p = slugProblem(slug);
      expect({ slug, refused: p !== null }).toEqual({ slug, refused: true });
      if (slug.length >= SLUG_MIN_LENGTH && ID_PATTERN.test(slug)) expect({ slug, code: p?.code }).toEqual({ slug, code: 'reserved' });
    }
    expect(isReservedSlug('News')).toBe(true);
  });

  it('reserves the routes the site has and the W7 routes', () => {
    for (const slug of ['news', 'admin', 'api', 'preview', 'privacy', 'terms', 'disclaimer', 'about', 'contact', 'faq', 'features', 'download']) {
      expect(isReservedSlug(slug)).toBe(true);
    }
  });

  const web = join(__dirname, '..', '..', '..', 'web', 'src', 'content', 'site', 'reserved-ids.ts');
  (existsSync(web) ? it : it.skip)('equals the website’s list (web/src/content/site/reserved-ids.ts)', () => {
    const src = readFileSync(web, 'utf8');
    const start = src.indexOf('RESERVED_SLUGS');
    const block = src.slice(src.indexOf('[', start), src.indexOf(']', start) + 1);
    const listed = [...block.replace(/\/\/[^\n]*/g, '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...RESERVED_SLUGS].sort());
  });
});
