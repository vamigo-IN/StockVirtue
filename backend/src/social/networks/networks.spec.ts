import { SocialClients } from './clients';
import { SocialApiError, type FetchFn } from './http';
import { channelRef } from './telegram';
import { pkcePair } from './x';

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}
type Reply = {
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
  body?: string;
};
type Route = [
  method: string,
  match: RegExp,
  reply: Reply | ((s: Seen) => Reply),
];

/** A fake network: the first route matching method and URL answers. */
function fakeNet(routes: Route[]) {
  const seen: Seen[] = [];
  const fetchFn: FetchFn = (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body =
      typeof init?.body === 'string'
        ? init.body
        : init?.body
          ? `<${(init.body as Uint8Array).length} bytes>`
          : '';
    const s = { method, url, headers, body };
    seen.push(s);
    const r = routes.find(([m, re]) => m === method && re.test(url));
    if (!r) return Promise.resolve(new Response('no route', { status: 599 }));
    const reply = typeof r[2] === 'function' ? r[2](s) : r[2];
    const text =
      reply.body ??
      (reply.json !== undefined ? JSON.stringify(reply.json) : '');
    return Promise.resolve(
      new Response(text, {
        status: reply.status ?? 200,
        headers: reply.headers,
      }),
    );
  };
  const clients = SocialClients.with(fetchFn, () => Promise.resolve());
  return { clients, seen };
}

const form = (s: Seen) => Object.fromEntries(new URLSearchParams(s.body));

async function rejects(p: Promise<unknown>): Promise<SocialApiError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof SocialApiError) return err;
    throw err;
  }
  throw new Error('expected a SocialApiError');
}

describe('X', () => {
  const app = { clientId: 'cid', clientSecret: 'sec' };

  it('builds a PKCE sign-in address', () => {
    const { clients } = fakeNet([]);
    const { verifier, challenge } = pkcePair();
    expect(verifier).not.toBe(challenge);
    const url = new URL(
      clients.x.authorizeUrl({
        app,
        redirectUri: 'https://stockvirtue.com/admin/connect/x',
        state: 'st',
        challenge,
      }),
    );
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(url.searchParams.get('scope')).toBe(
      'tweet.read tweet.write users.read offline.access',
    );
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('st');
  });

  it('swaps the code with Basic auth and posts', async () => {
    const { clients, seen } = fakeNet([
      [
        'POST',
        /oauth2\/token$/,
        { json: { access_token: 'at', refresh_token: 'rt', expires_in: 7200 } },
      ],
      [
        'GET',
        /users\/me/,
        {
          json: {
            data: { id: '42', name: 'StockVirtue', username: 'stockvirtue' },
          },
        },
      ],
      [
        'POST',
        /2\/tweets$/,
        { status: 201, json: { data: { id: '9001', text: 'x' } } },
      ],
    ]);
    const t = await clients.x.exchange({
      app,
      code: 'c0de',
      redirectUri: 'https://r',
      verifier: 'v',
    });
    expect(t).toMatchObject({ accessToken: 'at', refreshToken: 'rt' });
    expect(t.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 7000_000);
    const tokenCall = seen[0];
    expect(tokenCall.headers.authorization).toBe(
      `Basic ${Buffer.from('cid:sec').toString('base64')}`,
    );
    expect(form(tokenCall)).toMatchObject({
      grant_type: 'authorization_code',
      code: 'c0de',
      code_verifier: 'v',
    });
    const me = await clients.x.me('at');
    expect(me.username).toBe('stockvirtue');
    const p = await clients.x.post('at', 'Hello', 'stockvirtue');
    expect(p).toEqual({
      externalId: '9001',
      url: 'https://x.com/stockvirtue/status/9001',
    });
    expect(JSON.parse(seen[2].body)).toEqual({ text: 'Hello' });
    expect(seen[2].headers.authorization).toBe('Bearer at');
  });

  it('sorts X errors', async () => {
    const { clients } = fakeNet([
      [
        'POST',
        /2\/tweets$/,
        {
          status: 401,
          json: { title: 'Unauthorized', detail: 'Unauthorized' },
        },
      ],
      [
        'POST',
        /oauth2\/token$/,
        {
          status: 400,
          json: {
            error: 'invalid_grant',
            error_description: 'Value passed for the token was invalid.',
          },
        },
      ],
    ]);
    expect((await rejects(clients.x.post('at', 'x', null))).kind).toBe('auth');
    const e = await rejects(clients.x.refresh(app, 'rt'));
    expect(e.kind).toBe('auth');
    expect(e.message).toContain('Value passed for the token was invalid');

    const rate = fakeNet([
      [
        'POST',
        /2\/tweets$/,
        {
          status: 429,
          json: { title: 'Too Many Requests' },
          headers: { 'retry-after': '120' },
        },
      ],
    ]);
    const r = await rejects(rate.clients.x.post('at', 'x', null));
    expect(r.kind).toBe('rate');
    expect(r.retryAfterMs).toBe(120_000);

    const dup = fakeNet([
      [
        'POST',
        /2\/tweets$/,
        {
          status: 403,
          json: {
            detail:
              'You are not allowed to create a Tweet with duplicate content.',
          },
        },
      ],
    ]);
    expect((await rejects(dup.clients.x.post('at', 'x', null))).kind).toBe(
      'rejected',
    );
  });

  it('treats an unreachable network as temporary', async () => {
    const clients = SocialClients.with(() =>
      Promise.reject(new TypeError('fetch failed')),
    );
    const e = await rejects(clients.x.post('at', 'x', null));
    expect(e.kind).toBe('temporary');
    expect(e.message).toContain('api.x.com');
  });
});

describe('Facebook and Instagram', () => {
  const app = { appId: 'app', appSecret: 'sec', configId: '', instagram: true };

  it('asks for Page and Instagram permissions, or uses a business configuration', () => {
    const { clients } = fakeNet([]);
    const plainUrl = new URL(
      clients.meta.authorizeUrl({ app, redirectUri: 'https://r', state: 's' }),
    );
    expect(plainUrl.searchParams.get('scope')).toContain('pages_manage_posts');
    expect(plainUrl.searchParams.get('scope')).toContain(
      'instagram_content_publish',
    );
    const biz = new URL(
      clients.meta.authorizeUrl({
        app: { ...app, configId: '123' },
        redirectUri: 'https://r',
        state: 's',
      }),
    );
    expect(biz.searchParams.get('config_id')).toBe('123');
    expect(biz.searchParams.get('scope')).toBeNull();
  });

  it('gets a long-lived token and the Pages with their Instagram accounts', async () => {
    const { clients } = fakeNet([
      [
        'GET',
        /oauth\/access_token\?.*code=/,
        { json: { access_token: 'short' } },
      ],
      [
        'GET',
        /oauth\/access_token\?.*fb_exchange_token=short/,
        { json: { access_token: 'long', expires_in: 5184000 } },
      ],
      [
        'GET',
        /me\/accounts/,
        {
          json: {
            data: [
              {
                id: 'p1',
                name: 'StockVirtue',
                access_token: 'pt1',
                tasks: ['CREATE_CONTENT', 'MANAGE'],
                picture: { data: { url: 'https://pic' } },
                instagram_business_account: {
                  id: 'ig1',
                  username: 'stockvirtue',
                },
              },
              {
                id: 'p2',
                name: 'Other',
                access_token: 'pt2',
                tasks: ['ANALYZE'],
              },
            ],
          },
        },
      ],
    ]);
    const user = await clients.meta.exchange({
      app,
      code: 'c',
      redirectUri: 'https://r',
    });
    expect(user.accessToken).toBe('long');
    const pages = await clients.meta.pages(user.accessToken);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatchObject({
      id: 'p1',
      accessToken: 'pt1',
      canPost: true,
      pictureUrl: 'https://pic',
      instagram: { id: 'ig1', username: 'stockvirtue' },
    });
    expect(pages[1].canPost).toBe(false);
    expect(pages[1].instagram).toBeNull();
  });

  it('posts a link to the Page', async () => {
    const { clients, seen } = fakeNet([
      ['POST', /p1\/feed$/, { json: { id: 'p1_77' } }],
    ]);
    const r = await clients.meta.postToPage('pt', 'p1', {
      message: 'Hello',
      link: 'https://stockvirtue.com/news/a',
    });
    expect(r).toEqual({
      externalId: 'p1_77',
      url: 'https://www.facebook.com/p1_77',
    });
    expect(form(seen[0])).toEqual({
      message: 'Hello',
      link: 'https://stockvirtue.com/news/a',
      access_token: 'pt',
    });
  });

  it('publishes an Instagram picture once Meta has processed it', async () => {
    let checks = 0;
    const { clients, seen } = fakeNet([
      ['POST', /ig1\/media$/, { json: { id: 'c1' } }],
      [
        'GET',
        /\/c1\?/,
        () => ({
          json: { status_code: ++checks < 2 ? 'IN_PROGRESS' : 'FINISHED' },
        }),
      ],
      ['POST', /ig1\/media_publish$/, { json: { id: 'm1' } }],
      [
        'GET',
        /\/m1\?/,
        { json: { permalink: 'https://www.instagram.com/p/abc/' } },
      ],
    ]);
    const r = await clients.meta.postToInstagram('pt', 'ig1', {
      imageUrl: 'https://stockvirtue.com/news/a/image/instagram.jpg',
      caption: 'Cap',
    });
    expect(r).toEqual({
      externalId: 'm1',
      url: 'https://www.instagram.com/p/abc/',
    });
    expect(form(seen[0])).toMatchObject({
      image_url: 'https://stockvirtue.com/news/a/image/instagram.jpg',
      caption: 'Cap',
    });
    expect(checks).toBe(2);
  });

  it('refuses a picture Instagram couldn’t use', async () => {
    const { clients } = fakeNet([
      ['POST', /ig1\/media$/, { json: { id: 'c1' } }],
      [
        'GET',
        /\/c1\?/,
        { json: { status_code: 'ERROR', status: 'Unsupported image' } },
      ],
    ]);
    const e = await rejects(
      clients.meta.postToInstagram('pt', 'ig1', {
        imageUrl: 'u',
        caption: 'c',
      }),
    );
    expect(e.kind).toBe('rejected');
    expect(e.message).toContain('Unsupported image');
  });

  it('sorts Graph errors', async () => {
    const answer = (error: object, status = 400) =>
      fakeNet([
        ['POST', /feed$/, { status, json: { error } }],
      ]).clients.meta.postToPage('pt', 'p1', { message: 'm', link: 'l' });
    expect(
      (
        await rejects(
          answer({ message: 'Session expired', code: 190, error_subcode: 463 }),
        )
      ).kind,
    ).toBe('auth');
    expect(
      (await rejects(answer({ message: 'No permission', code: 200 }, 403)))
        .kind,
    ).toBe('auth');
    expect(
      (await rejects(answer({ message: 'Too many calls', code: 4 }))).kind,
    ).toBe('rate');
    expect(
      (
        await rejects(
          answer({ message: 'Max posts', code: 9, error_subcode: 2207042 }),
        )
      ).kind,
    ).toBe('rate');
    expect(
      (
        await rejects(
          answer({ message: 'Unknown', code: 2, is_transient: true }, 500),
        )
      ).kind,
    ).toBe('temporary');
    expect(
      (await rejects(answer({ message: 'Bad link', code: 100 }))).kind,
    ).toBe('rejected');
    // An app setting, not a passing fault: no "try again", and say which.
    const desktop = await rejects(
      answer({
        message:
          'The request is invalid because the app is configured as a desktop app',
        code: 1,
      }),
    );
    expect(desktop.kind).toBe('rejected');
    expect(desktop.message).toContain('desktop app. In Meta for Developers');
    expect(desktop.message).toContain('"Native or desktop app?" to No');
    expect(
      (await rejects(answer({ message: 'Unknown error', code: 1 }, 503))).kind,
    ).toBe('temporary');

    // A Page post without the permissions (Meta's text as it comes, with
    // its stray backslashes): said plainly, with what to fix.
    const page = await rejects(
      answer(
        {
          message:
            '(#200) If posting to a group, requires app being installed in the group, and \\ either publish_to_groups permission with user token, or both pages_read_engagement and pages_manage_posts permission with page token; If posting to a page, \\ requires both pages_read_engagement and pages_manage_posts as an admin with sufficient administrative permission',
          type: 'OAuthException',
          code: 200,
        },
        403,
      ),
    );
    expect(page.kind).toBe('auth');
    expect(page.message).toBe(
      'Facebook: (#200) Posting to a Page needs the pages_manage_posts and pages_read_engagement permissions, from someone whose Page role can create posts. Add any permission named here to the Meta app’s Facebook Login configuration if it’s missing.',
    );
    const ig = await rejects(
      answer(
        {
          message:
            '(#10) Requires instagram_content_publish permission to manage the object',
          code: 10,
        },
        403,
      ),
    );
    expect(ig.kind).toBe('auth');
    expect(ig.message).toBe(
      'Facebook: (#10) Requires instagram_content_publish permission to manage the object. Add any permission named here to the Meta app’s Facebook Login configuration if it’s missing.',
    );
    // An expired sign-in names no permission: connecting again is the fix.
    expect(
      (
        await rejects(
          answer({ message: 'Session has expired', code: 190 }, 400),
        )
      ).message,
    ).toBe('Facebook: Session has expired');
    // Stray backslashes go, wherever they come.
    expect(
      (await rejects(answer({ message: 'Invalid \\ link', code: 100 })))
        .message,
    ).toBe('Facebook: Invalid link');
  });

  it('reads the permissions a sign-in granted', async () => {
    const { clients, seen } = fakeNet([
      [
        'GET',
        /debug_token\?/,
        {
          json: {
            data: {
              is_valid: true,
              scopes: ['pages_show_list', 'pages_manage_posts'],
            },
          },
        },
      ],
    ]);
    const got = await clients.meta.grantedScopes(app, 'usertoken');
    expect([...(got ?? [])]).toEqual(['pages_show_list', 'pages_manage_posts']);
    const q = new URL(seen[0].url).searchParams;
    expect(q.get('input_token')).toBe('usertoken');
    expect(q.get('access_token')).toBe('app|sec');
    // When Facebook won't say, nothing is guessed.
    expect(await fakeNet([]).clients.meta.grantedScopes(app, 't')).toBeNull();
    expect(
      await fakeNet([
        ['GET', /debug_token\?/, { json: { data: { is_valid: true } } }],
      ]).clients.meta.grantedScopes(app, 't'),
    ).toBeNull();
  });
});

describe('LinkedIn', () => {
  const app = { clientId: 'cid', clientSecret: 'sec', organizations: true };

  it('asks for company page permissions only when the app has them', () => {
    const { clients } = fakeNet([]);
    const withOrgs = new URL(
      clients.linkedin.authorizeUrl({ app, redirectUri: 'r', state: 's' }),
    );
    // A Community Management app has no OpenID Connect: basic profile.
    expect(withOrgs.searchParams.get('scope')).toBe(
      'r_basicprofile w_member_social w_organization_social rw_organization_admin',
    );
    const member = new URL(
      clients.linkedin.authorizeUrl({
        app: { ...app, organizations: false },
        redirectUri: 'r',
        state: 's',
      }),
    );
    expect(member.searchParams.get('scope')).toBe(
      'openid profile w_member_social',
    );
  });

  it('reads the member from the basic profile when the app has no OpenID Connect', async () => {
    const { clients, seen } = fakeNet([
      [
        'GET',
        /v2\/userinfo$/,
        {
          status: 403,
          json: {
            status: 403,
            serviceErrorCode: 100,
            code: 'ACCESS_DENIED',
            message:
              'Not enough permissions to access: userinfo.GET.NO_VERSION',
          },
        },
      ],
      [
        'GET',
        /v2\/me$/,
        {
          json: {
            id: 'xyz',
            localizedFirstName: 'Asha',
            localizedLastName: 'Rao',
            vanityName: 'asha-rao',
          },
        },
      ],
    ]);
    expect(await clients.linkedin.me('at')).toEqual({
      urn: 'urn:li:person:xyz',
      name: 'Asha Rao',
      username: 'asha-rao',
      pictureUrl: null,
      profileUrl: 'https://www.linkedin.com/in/asha-rao/',
    });
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual([
      '/v2/userinfo',
      '/v2/me',
    ]);
    expect(seen[1].headers.authorization).toBe('Bearer at');

    // A sign-in that ran out is no reason to try the other way.
    const expired = fakeNet([
      [
        'GET',
        /v2\/userinfo$/,
        {
          status: 401,
          json: {
            status: 401,
            code: 'EXPIRED_ACCESS_TOKEN',
            message: 'Expired',
          },
        },
      ],
    ]);
    expect((await rejects(expired.clients.linkedin.me('old'))).kind).toBe(
      'auth',
    );
    expect(expired.seen).toHaveLength(1);
    // Neither way allowed: the basic profile's refusal is what's said.
    const neither = fakeNet([
      ['GET', /v2\/userinfo$/, { status: 403, json: { message: 'No' } }],
      [
        'GET',
        /v2\/me$/,
        { status: 403, json: { message: 'Not enough permissions' } },
      ],
    ]);
    const e = await rejects(neither.clients.linkedin.me('t'));
    expect(e.kind).toBe('auth');
    expect(e.message).toBe('LinkedIn: Not enough permissions');
  });

  it('finds the member and the pages they may post as', async () => {
    const { clients, seen } = fakeNet([
      [
        'POST',
        /accessToken$/,
        { json: { access_token: 'at', expires_in: 5184000 } },
      ],
      [
        'GET',
        /v2\/userinfo$/,
        { json: { sub: 'abc', name: 'Asha Rao', picture: 'https://p' } },
      ],
      [
        'GET',
        /organizationAcls/,
        {
          json: {
            elements: [
              {
                organization: 'urn:li:organization:5',
                role: 'ADMINISTRATOR',
                state: 'APPROVED',
              },
              {
                organization: 'urn:li:organization:6',
                role: 'ANALYST',
                state: 'APPROVED',
              },
            ],
          },
        },
      ],
      [
        'GET',
        /organizations\/5$/,
        { json: { localizedName: 'StockVirtue', vanityName: 'stockvirtue' } },
      ],
    ]);
    const t = await clients.linkedin.exchange({
      app,
      code: 'c',
      redirectUri: 'r',
    });
    expect(t.refreshToken).toBeNull();
    const me = await clients.linkedin.me(t.accessToken);
    expect(me.urn).toBe('urn:li:person:abc');
    const orgs = await clients.linkedin.organizations(t.accessToken);
    expect(orgs).toEqual([
      {
        urn: 'urn:li:organization:5',
        name: 'StockVirtue',
        username: 'stockvirtue',
        pictureUrl: null,
        profileUrl: 'https://www.linkedin.com/company/stockvirtue',
      },
    ]);
    const acl = seen.find((s) => s.url.includes('organizationAcls'))!;
    expect(acl.headers['linkedin-version']).toMatch(/^\d{6}$/);
    expect(acl.headers['x-restli-protocol-version']).toBe('2.0.0');
  });

  it('uploads a thumbnail and posts an article card', async () => {
    const { clients, seen } = fakeNet([
      [
        'POST',
        /images\?action=initializeUpload$/,
        {
          json: {
            value: {
              uploadUrl: 'https://upload.example/u1',
              image: 'urn:li:image:I1',
            },
          },
        },
      ],
      ['PUT', /upload\.example\/u1$/, { status: 201 }],
      [
        'POST',
        /rest\/posts$/,
        { status: 201, headers: { 'x-restli-id': 'urn:li:share:99' } },
      ],
    ]);
    const image = await clients.linkedin.uploadImage(
      'at',
      'urn:li:organization:5',
      new Uint8Array([1, 2, 3]),
    );
    expect(image).toBe('urn:li:image:I1');
    const r = await clients.linkedin.post('at', {
      author: 'urn:li:organization:5',
      commentary: 'Rates \\(unchanged\\)',
      source: 'https://stockvirtue.com/news/a',
      title: 'Headline',
      description: 'Desc',
      thumbnail: image,
    });
    expect(r.externalId).toBe('urn:li:share:99');
    expect(r.url).toBe(
      'https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A99/',
    );
    const body = JSON.parse(seen[2].body) as Record<string, unknown>;
    expect(body).toMatchObject({
      author: 'urn:li:organization:5',
      visibility: 'PUBLIC',
      lifecycleState: 'PUBLISHED',
      content: {
        article: {
          source: 'https://stockvirtue.com/news/a',
          title: 'Headline',
          thumbnail: 'urn:li:image:I1',
        },
      },
    });
  });

  it('treats a missing permission as needing a new sign-in', async () => {
    const { clients } = fakeNet([
      [
        'POST',
        /rest\/posts$/,
        {
          status: 403,
          json: {
            status: 403,
            code: 'ACCESS_DENIED',
            message: 'Not enough permissions',
          },
        },
      ],
    ]);
    const e = await rejects(
      clients.linkedin.post('at', {
        author: 'a',
        commentary: 'c',
        source: 's',
        title: 't',
        description: 'd',
        thumbnail: null,
      }),
    );
    expect(e.kind).toBe('auth');
  });
});

describe('Threads', () => {
  const app = { appId: 'tid', appSecret: 'tsec' };

  it('swaps the code for a long-lived token', async () => {
    const { clients, seen } = fakeNet([
      [
        'POST',
        /oauth\/access_token$/,
        { json: { access_token: 'short', user_id: 12345 } },
      ],
      [
        'GET',
        /access_token\?grant_type=th_exchange_token/,
        { json: { access_token: 'long', expires_in: 5183944 } },
      ],
    ]);
    const t = await clients.threads.exchange({
      app,
      code: 'c',
      redirectUri: 'r',
    });
    expect(t).toMatchObject({ accessToken: 'long', userId: '12345' });
    expect(form(seen[0])).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'tid',
    });
  });

  it('posts text with the link card and one topic tag', async () => {
    const { clients, seen } = fakeNet([
      ['POST', /12345\/threads$/, { json: { id: 'c9' } }],
      ['GET', /\/c9\?/, { json: { status: 'FINISHED' } }],
      ['POST', /12345\/threads_publish$/, { json: { id: 'p9' } }],
      [
        'GET',
        /\/p9\?/,
        { json: { permalink: 'https://www.threads.net/@sv/post/x' } },
      ],
    ]);
    const r = await clients.threads.post('tok', '12345', {
      text: 'Hello',
      link: 'https://stockvirtue.com/news/a',
      topic: 'M&M.Results',
    });
    expect(r).toEqual({
      externalId: 'p9',
      url: 'https://www.threads.net/@sv/post/x',
    });
    expect(form(seen[0])).toMatchObject({
      media_type: 'TEXT',
      text: 'Hello',
      link_attachment: 'https://stockvirtue.com/news/a',
      topic_tag: 'MMResults',
    });
  });
});

describe('Telegram', () => {
  const token = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ';

  it('reads channel names in their usual forms', () => {
    expect(channelRef('@stockvirtue')).toBe('@stockvirtue');
    expect(channelRef('https://t.me/stockvirtue')).toBe('@stockvirtue');
    expect(channelRef('t.me/stockvirtue/')).toBe('@stockvirtue');
    expect(channelRef('-1001234567890')).toBe('-1001234567890');
    expect(channelRef('not a channel!')).toBeNull();
  });

  it('checks the bot may post in the channel', async () => {
    const ok = fakeNet([
      [
        'POST',
        /getMe$/,
        { json: { ok: true, result: { id: 7, username: 'sv_bot' } } },
      ],
      [
        'POST',
        /getChat$/,
        {
          json: {
            ok: true,
            result: {
              id: -100123,
              title: 'StockVirtue',
              username: 'stockvirtue',
              type: 'channel',
            },
          },
        },
      ],
      [
        'POST',
        /getChatMember$/,
        {
          json: {
            ok: true,
            result: { status: 'administrator', can_post_messages: true },
          },
        },
      ],
    ]);
    await expect(
      ok.clients.telegram.verify(token, '@stockvirtue'),
    ).resolves.toEqual({
      chatId: '-100123',
      title: 'StockVirtue',
      username: 'stockvirtue',
      botUsername: 'sv_bot',
    });

    const notAdmin = fakeNet([
      [
        'POST',
        /getMe$/,
        { json: { ok: true, result: { id: 7, username: 'sv_bot' } } },
      ],
      [
        'POST',
        /getChat$/,
        {
          json: {
            ok: true,
            result: { id: -100123, title: 'SV', type: 'channel' },
          },
        },
      ],
      [
        'POST',
        /getChatMember$/,
        { json: { ok: true, result: { status: 'member' } } },
      ],
    ]);
    const e = await rejects(notAdmin.clients.telegram.verify(token, '@sv'));
    expect(e.kind).toBe('rejected');
    expect(e.message).toContain('administrator');
  });

  it('posts with a large link preview, and sorts errors', async () => {
    const { clients, seen } = fakeNet([
      [
        'POST',
        /sendMessage$/,
        { json: { ok: true, result: { message_id: 55 } } },
      ],
    ]);
    const r = await clients.telegram.post(token, '-100123', {
      text: 'Hello',
      link: 'https://stockvirtue.com/news/a',
      username: 'stockvirtue',
    });
    expect(r).toEqual({ externalId: '55', url: 'https://t.me/stockvirtue/55' });
    expect(JSON.parse(seen[0].body)).toMatchObject({
      chat_id: '-100123',
      link_preview_options: {
        url: 'https://stockvirtue.com/news/a',
        prefer_large_media: true,
      },
    });

    const kicked = fakeNet([
      [
        'POST',
        /sendMessage$/,
        {
          status: 403,
          json: {
            ok: false,
            error_code: 403,
            description: 'Forbidden: bot was kicked from the channel chat',
          },
        },
      ],
    ]);
    expect(
      (
        await rejects(
          kicked.clients.telegram.post(token, '-1', {
            text: 't',
            link: 'l',
            username: null,
          }),
        )
      ).kind,
    ).toBe('auth');
    const flood = fakeNet([
      [
        'POST',
        /sendMessage$/,
        {
          status: 429,
          json: {
            ok: false,
            error_code: 429,
            description: 'Too Many Requests: retry after 30',
            parameters: { retry_after: 30 },
          },
        },
      ],
    ]);
    const f = await rejects(
      flood.clients.telegram.post(token, '-1', {
        text: 't',
        link: 'l',
        username: null,
      }),
    );
    expect(f.kind).toBe('rate');
    expect(f.retryAfterMs).toBe(30_000);
  });

  it('never puts the bot token in an error message', async () => {
    const clients = SocialClients.with(() =>
      Promise.reject(new TypeError('fetch failed')),
    );
    const e = await rejects(
      clients.telegram.post(token, '-1', {
        text: 't',
        link: 'l',
        username: null,
      }),
    );
    expect(e.message).not.toContain(token);
    expect(e.message).toContain('api.telegram.org');
  });
});
