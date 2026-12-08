import { NewsSourceType } from '@prisma/client';
import { SecretBox, SecretUnreadableError } from '../common/secret-box';
import { classify, suggestCategory } from './classifier';
import { FeedParseError, parseFeed, parseJsonApi } from './feed-parser';
import { isBlockedAddress } from './safe-fetch';
import { sourceHealth } from './source-health';
import { phraseKey, StockMatcher } from './stock-matcher';
import {
  canonicalUrl,
  headlineSimilarity,
  htmlToText,
  parseSourceDate,
  titleTokens,
} from './text';

describe('feed parser', () => {
  it('reads RSS 2.0 with CDATA, entities, guid and namespaces', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>Markets</title>
<item>
  <title><![CDATA[RBI keeps repo rate at 5.5% &amp; signals pause]]></title>
  <link>https://example.com/rbi-policy?utm_source=rss</link>
  <guid isPermaLink="false">rbi-2026-11-03</guid>
  <pubDate>Tue, 03 Nov 2026 10:30:00 +0530</pubDate>
  <description><![CDATA[<p>The <b>Reserve Bank</b> held rates.</p>]]></description>
  <content:encoded><![CDATA[<p>Full text here.</p>]]></content:encoded>
  <dc:creator>Desk</dc:creator>
  <category>Economy</category><category>Policy</category>
</item>
<item><title>Second</title><link>https://example.com/2</link></item>
</channel></rss>`;
    const feed = parseFeed(xml);
    expect(feed.kind).toBe('rss');
    expect(feed.title).toBe('Markets');
    expect(feed.items).toHaveLength(2);
    const [a] = feed.items;
    expect(a.title).toBe('RBI keeps repo rate at 5.5% &amp; signals pause');
    expect(htmlToText(a.title)).toBe(
      'RBI keeps repo rate at 5.5% & signals pause',
    );
    expect(a.id).toBe('rbi-2026-11-03');
    expect(a.url).toBe('https://example.com/rbi-policy?utm_source=rss');
    expect(htmlToText(a.summary ?? '')).toBe('The Reserve Bank held rates.');
    expect(htmlToText(a.content ?? '')).toBe('Full text here.');
    expect(a.author).toBe('Desk');
    expect(a.categories).toEqual(['Economy', 'Policy']);
  });

  it('reads Atom links and RDF items', () => {
    const atom =
      parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
      <entry><title type="html">One</title><id>urn:1</id>
        <link rel="self" href="https://x.com/self"/><link rel="alternate" href="https://x.com/one"/>
        <updated>2026-11-02T09:00:00Z</updated><summary>S</summary><author><name>N</name></author>
        <category term="Stocks"/></entry></feed>`);
    expect(atom.kind).toBe('atom');
    expect(atom.items[0]).toMatchObject({
      title: 'One',
      id: 'urn:1',
      url: 'https://x.com/one',
      author: 'N',
      categories: ['Stocks'],
    });
    const rdf =
      parseFeed(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel><title>R</title></channel><item><title>Item</title><link>https://r.com/1</link><dc:date>2026-11-01</dc:date></item></rdf:RDF>`);
    expect(rdf.kind).toBe('rdf');
    expect(rdf.items[0]).toMatchObject({
      title: 'Item',
      url: 'https://r.com/1',
      publishedAt: '2026-11-01',
    });
  });

  it('drops DOCTYPE entity declarations instead of expanding them', () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]>
      <rss><channel><item><title>Safe &lol2;</title></item></channel></rss>`;
    const feed = parseFeed(bomb);
    expect(feed.items[0].title).not.toContain('lollol');
  });

  it('explains web pages and junk', () => {
    expect(() =>
      parseFeed('<!doctype html><html><body>hi</body></html>'),
    ).toThrow(/web page/);
    expect(() => parseFeed('{"a":1}')).toThrow(FeedParseError);
    expect(() => parseFeed('<note><to>x</to></note>')).toThrow(
      /not an RSS or Atom/,
    );
  });

  it('maps JSON API fields by dot path', () => {
    const body = JSON.stringify({
      data: {
        articles: [
          {
            headline: 'H',
            link: 'https://j.com/1',
            ts: 1793520000,
            meta: { by: 'A' },
          },
          { nope: 1 },
        ],
      },
    });
    const feed = parseJsonApi(body, {
      itemsPath: 'data.articles',
      fields: {
        title: 'headline',
        url: 'link',
        publishedAt: 'ts',
        author: 'meta.by',
      },
    });
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]).toMatchObject({
      title: 'H',
      url: 'https://j.com/1',
      author: 'A',
    });
    expect(feed.items[0].publishedAt).toBe(
      new Date(1793520000 * 1000).toISOString(),
    );
    expect(() =>
      parseJsonApi(body, { itemsPath: 'data.nothing', fields: {} }),
    ).toThrow(/no list of items/);
  });
});

describe('text helpers', () => {
  it('canonicalises story links', () => {
    expect(
      canonicalUrl('https://Example.com/a?utm_source=x&id=7&fbclid=y#frag'),
    ).toBe('https://example.com/a?id=7');
    expect(canonicalUrl('/story/1', 'https://site.in/feed.xml')).toBe(
      'https://site.in/story/1',
    );
    expect(canonicalUrl('javascript:alert(1)')).toBeNull();
    expect(canonicalUrl('ftp://x.com/f')).toBeNull();
  });

  it('scores the same story high and different figures zero', () => {
    const a = titleTokens(
      'RBI keeps repo rate unchanged at 5.5%, signals long pause',
    );
    const b = titleTokens(
      'RBI keeps repo rate unchanged at 5.5% and signals a long pause',
    );
    expect(headlineSimilarity(a, b)).toBeGreaterThanOrEqual(0.6);
    const c = titleTokens('Sensex rises 300 points as banks gain');
    const d = titleTokens('Sensex rises 450 points as banks gain');
    expect(headlineSimilarity(c, d)).toBe(0);
    expect(
      headlineSimilarity(
        titleTokens('Infosys Q2 profit up'),
        titleTokens('Gold hits record'),
      ),
    ).toBe(0);
  });

  it('parses source dates, including IST and day-first dates', () => {
    expect(
      parseSourceDate('Tue, 27 Oct 2026 10:30:00 IST')?.toISOString(),
    ).toBe('2026-10-27T05:00:00.000Z');
    expect(parseSourceDate('27-10-2026 10:30')?.toISOString()).toBe(
      '2026-10-27T05:00:00.000Z',
    );
    expect(parseSourceDate('26/10/2026 04:15 PM')?.toISOString()).toBe(
      '2026-10-26T10:45:00.000Z',
    );
    // SEBI's feed: date only, with a zone.
    expect(parseSourceDate('30 Oct, 2026 +0530')?.toISOString()).toBe(
      '2026-10-29T18:30:00.000Z',
    );
    expect(parseSourceDate('30 Oct 2026 IST')?.toISOString()).toBe(
      '2026-10-29T18:30:00.000Z',
    );
    const now = new Date('2026-11-02T00:00:00Z');
    expect(parseSourceDate('2030-01-01T00:00:00Z', now)).toEqual(now);
    expect(parseSourceDate('1990-01-01')).toBeNull();
    expect(parseSourceDate('not a date')).toBeNull();
  });
});

describe('stock matcher', () => {
  const companies: [string, string][] = [
    ['RELIANCE', 'Reliance Industries Limited'],
    ['INFY', 'Infosys Limited'],
    ['TATASTEEL', 'Tata Steel Limited'],
    ['SBIN', 'State Bank of India'],
    ['BANKINDIA', 'Bank of India'],
    ['MARUTI', 'Maruti Suzuki India Limited'],
    ['M&M', 'Mahindra & Mahindra Limited'],
    ['TITAN', 'Titan Company Limited'],
    ['BSE', 'BSE Limited'],
  ];
  const aliases = [
    { alias: phraseKey('RIL'), symbol: 'RELIANCE' },
    { alias: phraseKey('Reserve Bank of India'), symbol: null },
    { alias: phraseKey('Old Co'), symbol: 'DELISTED' },
  ];
  const m = new StockMatcher(companies, aliases);
  const syms = (t: string) => m.match(t).map((x) => `${x.symbol}:${x.via}`);

  it('finds full names, the India-less variant, aliases and tickers', () => {
    expect(syms('Reliance Industries and Infosys lead gains')).toEqual([
      'RELIANCE:name',
      'INFY:name',
    ]);
    expect(syms('Maruti Suzuki raises prices')).toEqual(['MARUTI:name']);
    expect(syms('RIL shares jump; Tata Steel slips')).toEqual([
      'RELIANCE:alias',
      'TATASTEEL:name',
    ]);
    expect(syms('Mahindra and Mahindra, M&M results')).toEqual(['M&M:name']);
    expect(syms('Analysts upgrade INFY')).toEqual(['INFY:symbol']);
  });

  it('keeps out generic words, the RBI and shouted headlines', () => {
    expect(syms('Reserve Bank of India holds rates')).toEqual([]);
    expect(syms('State Bank of India cuts lending rates')).toEqual([
      'SBIN:name',
    ]);
    expect(syms('Reliance on imports grows')).toEqual([]);
    expect(syms('BSE Sensex closes higher')).toEqual([]);
    expect(syms('TITAN SHARES SURGE ON RESULTS')).toEqual([]);
    expect(syms('Old Co news')).toEqual([]);
  });
});

describe('classifier', () => {
  it('labels topics and suggests a category', () => {
    const topics = classify(
      'Lenskart IPO price band set; GMP rises',
      NewsSourceType.RSS,
    );
    expect(topics).toContain('ipo');
    expect(
      classify('Circular on mutual fund fees', NewsSourceType.SEBI),
    ).toContain('policy');
    expect(
      classify('Results of the auction held today', NewsSourceType.RBI),
    ).not.toContain('results');
    expect(
      classify('RIL shares jump after quarterly results', NewsSourceType.RSS),
    ).toContain('results');
    expect(
      classify('RBI issues directions on gold loans', NewsSourceType.RBI),
    ).not.toContain('commodities');
    expect(classify('Gold hits a record high', NewsSourceType.RSS)).toContain(
      'commodities',
    );
    const cats = [
      { id: 'c1', slug: 'markets', name: 'Markets' },
      { id: 'c2', slug: 'ipo', name: 'IPOs' },
    ];
    expect(suggestCategory(topics, cats, null)).toBe('c2');
    expect(suggestCategory(topics, cats, 'default')).toBe('default');
  });
});

describe('secret box', () => {
  const box = new SecretBox('k'.repeat(40));
  it('seals and opens, bound to its purpose', () => {
    const sealed = box.seal('sk-test-123', 'ai-provider');
    expect(sealed).not.toContain('sk-test-123');
    expect(box.open(sealed, 'ai-provider')).toBe('sk-test-123');
    expect(() => box.open(sealed, 'news-source')).toThrow(
      SecretUnreadableError,
    );
  });
  it('tells a different key from corruption', () => {
    const other = new SecretBox('z'.repeat(40));
    const sealed = other.seal('x', 'news-source');
    expect(box.ownsValue(sealed)).toBe(false);
    expect(() => box.open(sealed, 'news-source')).toThrow(
      /different encryption key/,
    );
    expect(() => box.open('garbage', 'news-source')).toThrow(
      SecretUnreadableError,
    );
  });
});

describe('safe fetch address checks', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.9',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    'fd00::1',
    'fe80::1',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(['8.8.8.8', '104.16.0.1', '2606:4700::1111'])('allows %s', (ip) =>
    expect(isBlockedAddress(ip)).toBe(false),
  );
});

describe('source health', () => {
  const base = {
    format: 'FEED' as const,
    isActive: true,
    consecutiveFailures: 0,
    pollMinutes: 15,
    createdAt: new Date(Date.now() - 60_000),
    lastSuccessAt: new Date(),
  };
  it('reads health from failures and schedule', () => {
    expect(sourceHealth(base)).toBe('healthy');
    expect(sourceHealth({ ...base, consecutiveFailures: 1 })).toBe('degraded');
    expect(sourceHealth({ ...base, consecutiveFailures: 3 })).toBe('failing');
    expect(sourceHealth({ ...base, isActive: false })).toBe('paused');
    expect(sourceHealth({ ...base, lastSuccessAt: null })).toBe('pending');
    expect(
      sourceHealth({
        ...base,
        lastSuccessAt: new Date(Date.now() - 2 * 3_600_000),
      }),
    ).toBe('degraded');
    expect(sourceHealth({ ...base, format: 'NONE' })).toBe('manual');
  });
});
