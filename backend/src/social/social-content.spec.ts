import {
  charLength,
  composePost,
  hashtag,
  hashtagsFrom,
  linkedInCommentary,
  littleText,
  metaDescription,
  shorten,
  xLength,
} from './social-content';
import {
  readAccountSettings,
  readSetup,
  trackedStoryUrl,
  connectRedirectUri,
} from './social-config';

const story = {
  slug: 'rbi-holds-repo-rate',
  title: 'RBI holds the repo rate at 6.5% for a fifth time',
  description:
    'The Reserve Bank of India kept its key lending rate unchanged on Friday, as inflation stayed above its target.',
  tags: ['RBI', 'interest rates', 'Nifty 50', '2026', 'rbi', 'M&M'],
};
const link =
  'https://stockvirtue.com/news/rbi-holds-repo-rate?utm_source=x&utm_medium=social';
const plain = 'https://stockvirtue.com/news/rbi-holds-repo-rate';

describe('hashtags', () => {
  it('runs words together and capitalises lowercase words', () => {
    expect(hashtag('stock market')).toBe('StockMarket');
    expect(hashtag('Nifty 50')).toBe('Nifty50');
    expect(hashtag('IPO')).toBe('IPO');
    expect(hashtag('q2 results')).toBe('Q2Results');
    expect(hashtag('M&M')).toBe('MM');
    expect(hashtag('iPhone sales')).toBe('IPhoneSales');
  });

  it('keeps Indian scripts with their vowel signs', () => {
    expect(hashtag('शेयर बाजार')).toBe('शेयरबाजार');
  });

  it('drops digit-only, empty and very long tags', () => {
    expect(hashtag('2026')).toBeNull();
    expect(hashtag(' — ')).toBeNull();
    expect(hashtag('a'.repeat(41))).toBeNull();
  });

  it('dedupes case-insensitively and stops at the limit', () => {
    expect(hashtagsFrom(story.tags, 10)).toEqual([
      'RBI',
      'InterestRates',
      'Nifty50',
      'MM',
    ]);
    expect(hashtagsFrom(story.tags, 2)).toEqual(['RBI', 'InterestRates']);
    expect(hashtagsFrom(story.tags, 0)).toEqual([]);
  });
});

describe('lengths', () => {
  it('counts X links as 23 and wide characters as 2', () => {
    expect(xLength('hello')).toBe(5);
    expect(xLength(`see ${link}`)).toBe(4 + 23);
    expect(xLength('日本')).toBe(4);
    expect(xLength('😀')).toBe(2);
    expect(xLength('शेयर')).toBe(4);
  });

  it('shortens at a word break with an ellipsis', () => {
    const s = shorten('The quick brown fox jumps over the lazy dog', 20);
    expect(s).toBe('The quick brown fox…');
    expect(charLength(s)).toBeLessThanOrEqual(20);
    expect(shorten('short', 20)).toBe('short');
  });
});

describe('metaDescription', () => {
  it('prefers the SEO description, then summary, then standfirst, then headline', () => {
    const base = { title: 'T', subtitle: 'Sub', summary: 'Sum', seo: {} };
    expect(
      metaDescription({ ...base, seo: { description: ' SEO  text ' } }),
    ).toBe('SEO text');
    expect(metaDescription(base)).toBe('Sum');
    expect(metaDescription({ ...base, summary: '' })).toBe('Sub');
    expect(metaDescription({ ...base, summary: '', subtitle: null })).toBe('T');
  });
});

describe('composePost', () => {
  const opts = { hashtags: 3, link, plainLink: plain };

  it('X: description, hashtags and the link, within 280', () => {
    const c = composePost('X', story, opts);
    expect(c.text).toBe(
      `${story.description}\n\n#RBI #InterestRates #Nifty50\n\n${link}`,
    );
    expect(xLength(c.text)).toBeLessThanOrEqual(280);
  });

  it('X: a long description is cut and loses hashtags before it gets short', () => {
    const long = { ...story, description: 'Markets '.repeat(60).trim() };
    const c = composePost('X', long, { ...opts, hashtags: 5 });
    expect(xLength(c.text)).toBeLessThanOrEqual(280);
    expect(c.text.endsWith(link)).toBe(true);
    expect(c.body.endsWith('…')).toBe(true);
    expect(xLength(c.body)).toBeGreaterThanOrEqual(100);
  });

  it('Facebook: description and hashtags; the link goes as the card', () => {
    const c = composePost('FACEBOOK', story, opts);
    expect(c.text).toBe(`${story.description}\n\n#RBI #InterestRates #Nifty50`);
    expect(c.text).not.toContain('http');
    expect(c.link).toBe(link);
  });

  it('Instagram: headline first, the address spelled out, at most 5 hashtags', () => {
    const c = composePost('INSTAGRAM', story, { ...opts, hashtags: 5 });
    expect(c.text.startsWith(`${story.title}\n\n${story.description}`)).toBe(
      true,
    );
    expect(c.text).toContain(`Read the full story: ${plain}`);
    expect(c.text).not.toContain('utm_');
    expect(c.hashtags.length).toBeLessThanOrEqual(5);
  });

  it('Threads: within 500 and one topic tag', () => {
    const c = composePost(
      'THREADS',
      { ...story, description: 'x '.repeat(400) },
      opts,
    );
    expect(charLength(c.text)).toBeLessThanOrEqual(500);
    expect(c.hashtags).toEqual(['RBI']);
  });

  it('Telegram: description, hashtags and the link', () => {
    const c = composePost('TELEGRAM', story, opts);
    expect(c.text).toBe(
      `${story.description}\n\n#RBI #InterestRates #Nifty50\n\n${link}`,
    );
  });

  it('falls back to the headline when there is no description', () => {
    const c = composePost(
      'FACEBOOK',
      { ...story, description: '', tags: [] },
      opts,
    );
    expect(c.text).toBe(story.title);
  });
});

describe('LinkedIn little text', () => {
  it('escapes reserved characters and writes hashtags as LinkedIn hashtags', () => {
    expect(littleText('Q2 (YoY) up 5% @ #1 [est]')).toBe(
      'Q2 \\(YoY\\) up 5% \\@ \\#1 \\[est\\]',
    );
    expect(linkedInCommentary('Rates (unchanged)', ['RBI', 'Nifty50'])).toBe(
      'Rates \\(unchanged\\)\n\n{hashtag|\\#|RBI} {hashtag|\\#|Nifty50}',
    );
  });
});

describe('config', () => {
  it('clamps account settings to the network', () => {
    expect(
      readAccountSettings('INSTAGRAM', { hashtags: 30, dailyLimit: 999 }),
    ).toEqual({
      stories: 'ALL',
      hashtags: 5,
      dailyLimit: 50,
    });
    expect(readAccountSettings('THREADS', { stories: 'NEWSROOM' })).toEqual({
      stories: 'NEWSROOM',
      hashtags: 1,
      dailyLimit: 50,
    });
    expect(readAccountSettings('X', null).dailyLimit).toBe(20);
  });

  it('reads a partial setup with defaults', () => {
    const s = readSetup({ x: { clientId: ' abc ' }, utm: false });
    expect(s.x.clientId).toBe('abc');
    expect(s.meta.instagram).toBe(true);
    expect(s.linkedin.organizations).toBe(false);
    expect(s.utm).toBe(false);
  });

  it('builds links and sign-in returns', () => {
    expect(
      trackedStoryUrl('https://stockvirtue.com/', 'a b', 'FACEBOOK', true),
    ).toBe(
      'https://stockvirtue.com/news/a%20b?utm_source=facebook&utm_medium=social',
    );
    expect(trackedStoryUrl('https://stockvirtue.com', 'x', 'X', false)).toBe(
      'https://stockvirtue.com/news/x',
    );
    expect(connectRedirectUri('https://stockvirtue.com/', 'linkedin')).toBe(
      'https://stockvirtue.com/admin/connect/linkedin',
    );
  });
});
