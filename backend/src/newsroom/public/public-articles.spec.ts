import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { DEFAULT_HOMEPAGE } from '../homepage/homepage.dto';
import { parseHomepage } from '../homepage/homepage.service';
import { RESERVED_ARTICLE_SLUGS } from '../slug';
import {
  LISTED_SQL,
  inOrder,
  listedWhere,
  publicSocials,
  publicWhere,
} from './public-articles';
import { istDay } from './public-news.service';
import { revalidateSignature } from './site-revalidator';

describe('public visibility rule', () => {
  const now = new Date('2026-11-02T10:00:00Z');

  it('admits only published stories whose time has come', () => {
    expect(publicWhere(now)).toEqual({
      status: 'PUBLISHED',
      publishedAt: { lte: now },
    });
  });

  it('keeps retracted stories out of listings', () => {
    expect(listedWhere(now)).toEqual({
      status: 'PUBLISHED',
      publishedAt: { lte: now },
      retractedAt: null,
    });
  });

  it('says the same thing in SQL', () => {
    const sql = LISTED_SQL.sql;
    expect(sql).toContain(`a.status = 'PUBLISHED'`);
    expect(sql).toContain(`a."publishedAt" <= now()`);
    expect(sql).toContain(`a."retractedAt" IS NULL`);
  });
});

describe('reserved article addresses', () => {
  it('covers every section route under /news', () => {
    for (const route of [
      'search',
      'category',
      'tag',
      'author',
      'stocks',
      'markets',
      'ipo',
      'commodities',
      'education',
      'latest',
    ]) {
      expect(RESERVED_ARTICLE_SLUGS.has(route)).toBe(true);
    }
  });
});

describe('homepage layout parsing', () => {
  it('falls back to the default layout for anything unreadable', () => {
    expect(parseHomepage(null)).toBe(DEFAULT_HOMEPAGE);
    expect(parseHomepage([])).toBe(DEFAULT_HOMEPAGE);
    expect(parseHomepage({ sections: 'x' })).toBe(DEFAULT_HOMEPAGE);
  });

  it('drops malformed sections and keeps good ones', () => {
    const parsed = parseHomepage({
      sections: [
        { id: 'a', type: 'latest', enabled: true, title: 'Latest', limit: 4 },
        { id: 'b', type: 'widget', enabled: true, title: 'Unknown type' },
        { id: 'c', type: 'category', enabled: true, title: 'No category' },
        {
          id: 'd',
          type: 'category',
          enabled: false,
          title: 'IPO',
          categorySlug: 'ipo',
          limit: 99,
        },
      ],
    });
    expect(parsed.sections).toEqual([
      { id: 'a', type: 'latest', enabled: true, title: 'Latest', limit: 4 },
      {
        id: 'd',
        type: 'category',
        enabled: false,
        title: 'IPO',
        categorySlug: 'ipo',
      },
    ]);
  });
});

describe('helpers', () => {
  it('signs website refreshes with HMAC-SHA256 over timestamp and body', () => {
    const body = '{"tags":["news"]}';
    expect(revalidateSignature('k', '1700000000000', body)).toBe(
      createHmac('sha256', 'k').update(`1700000000000.${body}`).digest('hex'),
    );
  });

  it('keeps https social links only', () => {
    expect(
      publicSocials({
        twitter: 'https://x.com/sv',
        linkedin: 'javascript:alert(1)',
        website: 'http://plain.example',
        other: 'https://ignored.example',
      }),
    ).toEqual({ twitter: 'https://x.com/sv' });
  });

  it('keeps id order and drops missing rows', () => {
    expect(inOrder(['b', 'x', 'a'], [{ id: 'a' }, { id: 'b' }])).toEqual([
      { id: 'b' },
      { id: 'a' },
    ]);
  });

  it('counts days in India time', () => {
    expect(istDay(new Date('2026-11-01T18:29:00Z'))).toBe('2026-11-01');
    expect(istDay(new Date('2026-11-01T18:31:00Z'))).toBe('2026-11-02');
    expect(istDay(new Date('2026-11-02T10:00:00Z'), -1)).toBe('2026-11-01');
  });
});
