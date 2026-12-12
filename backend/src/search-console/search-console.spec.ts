/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await */
// Local only: the Search Console setup rules and Google client, against a
// fake Google that checks the signed JWT with the key's public half.
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import {
  foundingDateProblem,
  PAGE_LINK,
  readConfig,
  readProfiles,
} from '../site/site-config';
import { PublisherDto } from '../site/site.dto';
import {
  GoogleSearchConsole,
  SearchConsoleError,
} from './google-search-console';
import {
  nextCheckAfter,
  normaliseProperty,
  perSweep,
  propertyCovers,
  quotaDay,
  readKeyFile,
  readSetup,
  readStatus,
  retryAfter,
} from './search-console-config';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const EMAIL = 'checker@sv-project.iam.gserviceaccount.com';
const KEY = { clientEmail: EMAIL, privateKey, privateKeyId: 'kid-1' };
const keyFile = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'service_account',
    project_id: 'sv-project',
    private_key_id: 'kid-1',
    private_key: privateKey,
    client_email: EMAIL,
    ...o,
  });

const H = 3_600_000;
const D = 24 * H;

describe('Search Console setup rules', () => {
  it('reads a service account key file, or says what is wrong', () => {
    expect(readKeyFile(keyFile())).toEqual({ key: KEY });
    expect(readKeyFile('{ nope')).toEqual({
      problem: expect.stringMatching(/whole JSON key file/),
    });
    expect(readKeyFile(keyFile({ type: 'authorized_user' }))).toEqual({
      problem: expect.stringMatching(/isn’t a service account key/),
    });
    expect(readKeyFile(keyFile({ client_email: '' }))).toEqual({
      problem: expect.stringMatching(/no client_email or private_key/),
    });
    expect(
      readKeyFile(
        keyFile({
          private_key:
            '-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----\n',
        }),
      ),
    ).toEqual({ problem: expect.stringMatching(/can’t be read/) });
  });

  it('names properties as Search Console does', () => {
    expect(normaliseProperty('')).toBe('');
    expect(normaliseProperty('  stockvirtue.com ')).toBe(
      'sc-domain:stockvirtue.com',
    );
    expect(normaliseProperty('SC-DOMAIN:StockVirtue.com')).toBe(
      'sc-domain:stockvirtue.com',
    );
    expect(normaliseProperty('https://StockVirtue.com')).toBe(
      'https://stockvirtue.com/',
    );
    expect(normaliseProperty('https://stockvirtue.com/news')).toBe(
      'https://stockvirtue.com/news/',
    );
    expect(normaliseProperty('http://stockvirtue.com/')).toBe(
      'http://stockvirtue.com/',
    );
    expect(normaliseProperty('ftp://stockvirtue.com')).toBeNull();
    expect(normaliseProperty('https://stockvirtue.com/?a=1')).toBeNull();
    expect(normaliseProperty('not a property')).toBeNull();
  });

  it('knows which pages a property covers', () => {
    const domain = 'sc-domain:stockvirtue.com';
    expect(propertyCovers(domain, 'https://stockvirtue.com/news/a')).toBe(true);
    expect(propertyCovers(domain, 'http://www.stockvirtue.com/')).toBe(true);
    expect(propertyCovers(domain, 'https://evilstockvirtue.com/')).toBe(false);
    const prefix = 'https://stockvirtue.com/';
    expect(propertyCovers(prefix, 'https://stockvirtue.com/news/a')).toBe(true);
    expect(propertyCovers(prefix, 'https://stockvirtue.com/')).toBe(true);
    expect(propertyCovers(prefix, 'http://stockvirtue.com/news/a')).toBe(false);
    expect(propertyCovers(prefix, 'https://www.stockvirtue.com/x')).toBe(false);
    expect(propertyCovers(prefix, 'not a url')).toBe(false);
  });

  it('schedules checks: monthly once indexed, often while new', () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const wait = (indexed: boolean, age: number) =>
      nextCheckAfter(indexed, ago(age), now).getTime() - now.getTime();
    expect(wait(true, H)).toBe(30 * D);
    expect(wait(false, 2 * H)).toBe(2 * H);
    expect(wait(false, 12 * H)).toBe(6 * H);
    expect(wait(false, 3 * D)).toBe(D);
    expect(wait(false, 10 * D)).toBe(3 * D);
    expect(wait(false, 60 * D)).toBe(14 * D);
    const after = (n: number) => retryAfter(n, now).getTime() - now.getTime();
    expect([1, 2, 3, 6, 50].map(after)).toEqual([H, 2 * H, 4 * H, D, D]);
    expect([1, 144, 500, 2000, 10_000].map(perSweep)).toEqual([
      1, 1, 4, 14, 25,
    ]);
  });

  it('counts the quota by Google’s day (midnight Pacific)', () => {
    expect(quotaDay(new Date('2026-12-12T07:00:00Z'))).toBe('2026-12-11');
    expect(quotaDay(new Date('2026-12-12T09:00:00Z'))).toBe('2026-12-12');
    // Summer time: UTC−7.
    expect(quotaDay(new Date('2026-07-01T06:30:00Z'))).toBe('2026-06-30');
    expect(quotaDay(new Date('2026-07-01T07:30:00Z'))).toBe('2026-07-01');
  });

  it('reads stored setup and status defensively', () => {
    expect(readSetup(null)).toMatchObject({ enabled: false, dailyLimit: 500 });
    expect(readSetup({ dailyLimit: 99_999, enabled: 'yes' })).toMatchObject({
      enabled: false,
      dailyLimit: 2000,
    });
    expect(readSetup({ dailyLimit: 0 }).dailyLimit).toBe(1);
    expect(readSetup({ dailyLimit: 2.5 }).dailyLimit).toBe(500);
    expect(
      readStatus({ problem: 'x', problemAt: 'nope', lastOkAt: 5 }),
    ).toEqual({
      problem: 'x',
      problemAt: null,
      pausedUntil: null,
      lastOkAt: null,
    });
  });
});

describe('Publisher details', () => {
  it('takes site paths and https addresses as policy pages', () => {
    const ok = [
      '/editorial-policy',
      '/about/team',
      '/',
      'https://stockvirtue.com/corrections',
      'https://example.co.in/a?b=c#d',
    ];
    const bad = [
      '//evil.com/x',
      'http://stockvirtue.com/x',
      'javascript:alert(1)',
      '/a b',
      '/a"b',
      "/a'b",
      '/a<b',
      'https://localhost/x',
      'editorial-policy',
    ];
    for (const v of ok) expect([v, PAGE_LINK.test(v)]).toEqual([v, true]);
    for (const v of bad) expect([v, PAGE_LINK.test(v)]).toEqual([v, false]);
  });

  it('checks the founding date', () => {
    const now = new Date('2026-12-12T10:00:00Z');
    expect(foundingDateProblem('', now)).toBeNull();
    expect(foundingDateProblem('2024', now)).toBeNull();
    expect(foundingDateProblem('2024-06-01', now)).toBeNull();
    expect(foundingDateProblem('2026-12-12', now)).toBeNull();
    expect(foundingDateProblem('2024-02-30', now)).toMatch(/isn’t a real date/);
    expect(foundingDateProblem('2026-12-13', now)).toMatch(/future/);
    expect(foundingDateProblem('2027', now)).toMatch(/future/);
    expect(foundingDateProblem('1700', now)).toMatch(/year the publication/);
    expect(foundingDateProblem('24', now)).toMatch(/as a year/);
    expect(foundingDateProblem('2024-6-1', now)).toMatch(/as a year/);
  });

  it('reads other profiles line by line', () => {
    expect(
      readProfiles(
        ' https://t.me/stockvirtue \n\nhttps://T.me/StockVirtue\nhttps://www.threads.net/@stockvirtue\n',
      ),
    ).toEqual({
      profiles: ['https://t.me/stockvirtue', 'https://www.threads.net/@stockvirtue'],
      problem: null,
    });
    expect(readProfiles('http://t.me/x').problem).toMatch(/https:\/\//);
    expect(readProfiles('javascript:alert(1)').problem).toMatch(/Fix/);
    expect(readProfiles('https://x.com/a b').problem).toMatch(/Fix/);
    const eleven = Array.from({ length: 11 }, (_, i) => `https://p${i}.com/`);
    expect(readProfiles(eleven.join('\n')).problem).toMatch(/at most 10/);
    expect(readProfiles(eleven.slice(0, 10).join('\n')).problem).toBeNull();
  });

  it('merges the stored publisher group over the defaults', () => {
    expect(readConfig({}).publisher).toEqual({
      editorialPolicy: '',
      correctionsPolicy: '',
      ethicsPolicy: '',
      factCheckingPolicy: '',
      ownershipPage: '',
      teamPage: '',
      feedbackPage: '',
      foundingDate: '',
      otherProfiles: '',
    });
    const c = readConfig({
      publisher: { editorialPolicy: '/editorial', teamPage: 5, extra: 'x' },
      search: { noindex: true },
    });
    expect(c.publisher.editorialPolicy).toBe('/editorial');
    expect(c.publisher.teamPage).toBe('');
    expect('extra' in c.publisher).toBe(false);
    expect(c.search.noindex).toBe(true);
  });

  it('validates the Publisher form', async () => {
    const base = {
      editorialPolicy: '',
      correctionsPolicy: '',
      ethicsPolicy: '',
      factCheckingPolicy: '',
      ownershipPage: '',
      teamPage: '',
      feedbackPage: '',
      foundingDate: '',
      otherProfiles: '',
    };
    const errors = async (o: Record<string, unknown>) =>
      (await validate(plainToInstance(PublisherDto, { ...base, ...o }))).map(
        (e) => Object.values(e.constraints ?? {}).join(' '),
      );
    expect(await errors({})).toEqual([]);
    expect(
      await errors({ editorialPolicy: '  /editorial-policy  ', teamPage: 'https://x.com/team' }),
    ).toEqual([]);
    expect(await errors({ correctionsPolicy: '//evil.com' })).toEqual([
      'Corrections policy: enter a page of this site such as /editorial-policy, or a full https:// address.',
    ]);
    expect(await errors({ ownershipPage: 'javascript:alert(1)' })).toHaveLength(1);
    expect(await errors({ foundingDate: '2024-06-01-01' })).toHaveLength(1);
    expect(await errors({ otherProfiles: 5 })).toHaveLength(1);
  });
});

/** A fake Google: the token endpoint checks the JWT, URL Inspection answers per test. */
function fakeGoogle() {
  const calls: { url: string; body: string; auth: string | null }[] = [];
  let tokens = 0;
  let inspect: (body: Record<string, unknown>) => {
    status: number;
    json: unknown;
  } = () => ({
    status: 200,
    json: {
      inspectionResult: {
        inspectionResultLink: 'https://search.google.com/search-console/inspect?x=1',
        indexStatusResult: {
          verdict: 'PASS',
          coverageState: 'Submitted and indexed',
          robotsTxtState: 'ALLOWED',
          indexingState: 'INDEXING_ALLOWED',
          lastCrawlTime: '2026-12-11T08:00:00Z',
          pageFetchState: 'SUCCESSFUL',
          googleCanonical: 'https://stockvirtue.com/news/a',
        },
      },
    },
  });
  let token: () => { status: number; json: unknown } = () => ({
    status: 200,
    json: { access_token: `tok-${++tokens}`, expires_in: 3599 },
  });
  const fetchFn = (async (input: string, init: RequestInit) => {
    const body = typeof init.body === 'string' ? init.body : '';
    const auth = new Headers(init.headers).get('authorization');
    calls.push({ url: input, body, auth });
    const r = input.startsWith('https://oauth2.googleapis.com/token')
      ? token()
      : inspect(JSON.parse(body) as Record<string, unknown>);
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as unknown as typeof fetch;
  return {
    calls,
    fetchFn,
    setInspect(f: typeof inspect) {
      inspect = f;
    },
    setToken(f: typeof token) {
      token = f;
    },
  };
}

function decodeJwt(assertion: string) {
  const [h, c, s] = assertion.split('.');
  const verified = createVerify('RSA-SHA256')
    .update(`${h}.${c}`)
    .verify(publicKey, Buffer.from(s, 'base64url'));
  return {
    header: JSON.parse(Buffer.from(h, 'base64url').toString()),
    claims: JSON.parse(Buffer.from(c, 'base64url').toString()),
    verified,
  };
}

describe('Google Search Console client', () => {
  const property = 'sc-domain:stockvirtue.com';
  const page = 'https://stockvirtue.com/news/a';

  it('signs in with a signed JWT, inspects, and keeps the token', async () => {
    const g = fakeGoogle();
    const client = new GoogleSearchConsole();
    client.fetch = g.fetchFn;
    const r = await client.inspect(KEY, property, page);
    expect(r).toEqual({
      indexed: true,
      verdict: 'PASS',
      coverageState: 'Submitted and indexed',
      indexingState: 'INDEXING_ALLOWED',
      pageFetchState: 'SUCCESSFUL',
      robotsTxtState: 'ALLOWED',
      googleCanonical: 'https://stockvirtue.com/news/a',
      lastCrawlAt: new Date('2026-12-11T08:00:00Z'),
      link: 'https://search.google.com/search-console/inspect?x=1',
    });
    const [tokenCall, inspectCall] = g.calls;
    const form = new URLSearchParams(tokenCall.body);
    expect(form.get('grant_type')).toBe(
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    );
    const jwt = decodeJwt(form.get('assertion')!);
    expect(jwt.verified).toBe(true);
    expect(jwt.header).toEqual({ alg: 'RS256', typ: 'JWT', kid: 'kid-1' });
    expect(jwt.claims).toMatchObject({
      iss: EMAIL,
      scope: 'https://www.googleapis.com/auth/webmasters.readonly',
      aud: 'https://oauth2.googleapis.com/token',
    });
    expect(jwt.claims.exp - jwt.claims.iat).toBe(3600);
    expect(inspectCall.url).toBe(
      'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',
    );
    expect(inspectCall.auth).toBe('Bearer tok-1');
    expect(JSON.parse(inspectCall.body)).toEqual({
      inspectionUrl: page,
      siteUrl: property,
      languageCode: 'en-US',
    });

    // The token is kept: a second inspection asks Google once.
    g.setInspect(() => ({
      status: 200,
      json: {
        inspectionResult: {
          indexStatusResult: {
            verdict: 'NEUTRAL',
            coverageState: 'Crawled - currently not indexed',
          },
        },
      },
    }));
    const again = await client.inspect(KEY, property, page);
    expect(again).toMatchObject({
      indexed: false,
      verdict: 'NEUTRAL',
      coverageState: 'Crawled - currently not indexed',
      lastCrawlAt: null,
      link: null,
    });
    expect(g.calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);

    // forget() drops it.
    client.forget();
    await client.inspect(KEY, property, page);
    expect(g.calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(2);
  });

  it('signs in again once when Google says the token expired', async () => {
    const g = fakeGoogle();
    const client = new GoogleSearchConsole();
    client.fetch = g.fetchFn;
    await client.inspect(KEY, property, page);
    let first = true;
    const happy = { status: 200, json: { inspectionResult: {} } };
    g.setInspect(() => {
      if (first) {
        first = false;
        return { status: 401, json: { error: { code: 401 } } };
      }
      return happy;
    });
    await expect(client.inspect(KEY, property, page)).resolves.toMatchObject({
      indexed: false,
      verdict: null,
    });
    const auths = g.calls.filter((c) => c.auth).map((c) => c.auth);
    expect(auths).toEqual(['Bearer tok-1', 'Bearer tok-1', 'Bearer tok-2']);
  });

  const refusal = async (
    status: number,
    message: string | null,
    setup?: (g: ReturnType<typeof fakeGoogle>) => void,
  ) => {
    const g = fakeGoogle();
    g.setInspect(() => ({
      status,
      json: message === null ? {} : { error: { code: status, message } },
    }));
    setup?.(g);
    const client = new GoogleSearchConsole();
    client.fetch = g.fetchFn;
    try {
      await client.inspect(KEY, property, page);
    } catch (err) {
      expect(err).toBeInstanceOf(SearchConsoleError);
      const e = err as SearchConsoleError;
      return { kind: e.kind, message: e.message };
    }
    throw new Error('no refusal');
  };

  it('turns Google’s refusals into something to act on', async () => {
    expect(
      await refusal(
        403,
        "User does not have sufficient permission for site 'sc-domain:stockvirtue.com'. See also: https://support.google.com/webmasters/answer/2451999.",
      ),
    ).toEqual({
      kind: 'setup',
      message: expect.stringContaining(
        `Add ${EMAIL} as a user of sc-domain:stockvirtue.com in Search Console`,
      ),
    });
    expect(
      await refusal(
        403,
        'Google Search Console API has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=123 then retry.',
      ),
    ).toEqual({
      kind: 'setup',
      message: expect.stringMatching(/^Turn on the Google Search Console API/),
    });
    expect(
      await refusal(
        403,
        'You do not own this site, or the inspected URL is not part of this property.',
      ),
    ).toEqual({
      kind: 'setup',
      message: expect.stringMatching(/doesn’t include this page/),
    });
    expect(await refusal(429, 'Quota exceeded')).toMatchObject({ kind: 'quota' });
    expect(await refusal(503, null)).toMatchObject({ kind: 'temporary' });
    expect(await refusal(404, 'Not found')).toMatchObject({ kind: 'setup' });
    expect(await refusal(400, 'Invalid inspection URL.')).toEqual({
      kind: 'page',
      message: 'Google couldn’t inspect this page: Invalid inspection URL.',
    });
    expect(await refusal(400, null)).toEqual({
      kind: 'page',
      message: 'Google couldn’t inspect this page (error 400).',
    });
    expect(
      await refusal(200, null, (g) =>
        g.setToken(() => ({
          status: 400,
          json: { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' },
        })),
      ),
    ).toEqual({
      kind: 'setup',
      message: expect.stringMatching(
        /^Google refused the service account key \(Invalid JWT Signature\.\)/,
      ),
    });
    expect(
      await refusal(200, null, (g) =>
        g.setToken(() => ({ status: 503, json: {} })),
      ),
    ).toMatchObject({ kind: 'temporary' });
  });

  it('says so when Google can’t be reached', async () => {
    const client = new GoogleSearchConsole();
    client.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(
      client.inspect(KEY, property, page),
    ).rejects.toMatchObject({ kind: 'temporary' });
  });
});
