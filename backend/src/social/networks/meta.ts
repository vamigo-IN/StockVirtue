import {
  clip,
  expiresIn,
  field,
  realSleep,
  retryAfterMs,
  SocialApiError,
  SocialHttp,
  text,
  type HttpAnswer,
  type SocialErrorKind,
  type Sleep,
} from './http';

/**
 * Facebook Pages and the Instagram professional accounts linked to them,
 * through one Meta app (Facebook Login). A Page access token made from a
 * long-lived user token doesn't expire; Instagram posts use the token of
 * the Page the account is linked to.
 */
export const GRAPH_VERSION = 'v26.0';
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const DIALOG = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;

export const PAGE_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'business_management',
];
export const INSTAGRAM_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
];
/// What posting needs from a sign-in: a Page post, an Instagram post.
export const PAGE_POST_SCOPES = ['pages_manage_posts', 'pages_read_engagement'];
export const INSTAGRAM_POST_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
];

/// An Instagram picture is fetched and checked by Meta before it can be
/// published: look this many times, this far apart.
const CONTAINER_CHECKS = 10;
const CONTAINER_CHECK_MS = 3_000;

export interface MetaApp {
  appId: string;
  appSecret: string;
  configId: string;
  instagram: boolean;
}

export interface MetaPage {
  id: string;
  name: string;
  username: string | null;
  link: string | null;
  pictureUrl: string | null;
  accessToken: string;
  /** The signed-in person may create posts on the Page. */
  canPost: boolean;
  instagram: {
    id: string;
    username: string;
    name: string;
    pictureUrl: string | null;
  } | null;
}

export class MetaClient {
  constructor(
    private readonly http: SocialHttp,
    private readonly sleep: Sleep = realSleep,
  ) {}

  authorizeUrl(p: { app: MetaApp; redirectUri: string; state: string }) {
    const q = new URLSearchParams({
      client_id: p.app.appId,
      redirect_uri: p.redirectUri,
      state: p.state,
      response_type: 'code',
    });
    if (p.app.configId) {
      // Facebook Login for Business: the configuration lists the permissions.
      q.set('config_id', p.app.configId);
    } else {
      q.set(
        'scope',
        [...PAGE_SCOPES, ...(p.app.instagram ? INSTAGRAM_SCOPES : [])].join(
          ',',
        ),
      );
    }
    return `${DIALOG}?${q.toString()}`;
  }

  /** The sign-in code → a long-lived (about 60 days) user token. */
  async exchange(p: {
    app: MetaApp;
    code: string;
    redirectUri: string;
  }): Promise<{ accessToken: string; expiresAt: Date | null }> {
    const short = await this.get('oauth/access_token', {
      client_id: p.app.appId,
      client_secret: p.app.appSecret,
      redirect_uri: p.redirectUri,
      code: p.code,
    });
    const shortToken = text(field(short, 'access_token'));
    if (!shortToken) {
      throw new SocialApiError('Facebook sent no access token.', 'temporary');
    }
    const long = await this.get('oauth/access_token', {
      grant_type: 'fb_exchange_token',
      client_id: p.app.appId,
      client_secret: p.app.appSecret,
      fb_exchange_token: shortToken,
    });
    return {
      accessToken: text(field(long, 'access_token')) || shortToken,
      expiresAt: expiresIn(field(long, 'expires_in')),
    };
  }

  /**
   * The permissions a sign-in granted, or null when Facebook won't say
   * (posting tells then). Login for Business grants what the app's
   * configuration lists, less any the person switched off.
   */
  async grantedScopes(
    app: MetaApp,
    userToken: string,
  ): Promise<Set<string> | null> {
    try {
      const token = await this.get('debug_token', {
        input_token: userToken,
        access_token: `${app.appId}|${app.appSecret}`,
      });
      const scopes = field(field(token, 'data'), 'scopes');
      return Array.isArray(scopes)
        ? new Set(scopes.map((s) => text(s)).filter(Boolean))
        : null;
    } catch (err) {
      if (err instanceof SocialApiError) return null;
      throw err;
    }
  }

  /** The Pages the person manages, with Page tokens and linked Instagram accounts. */
  async pages(userToken: string): Promise<MetaPage[]> {
    const pages: MetaPage[] = [];
    let next: string | null = `${GRAPH}/me/accounts?${new URLSearchParams({
      fields:
        'id,name,username,link,access_token,tasks,picture{url},instagram_business_account{id,username,name,profile_picture_url}',
      limit: '100',
      access_token: userToken,
    }).toString()}`;
    for (let page = 0; next && page < 10; page++) {
      const res = await this.http.request(next);
      if (!res.ok) throw metaError(res, 'Facebook');
      const data = field(res.json, 'data');
      for (const p of Array.isArray(data) ? data : []) {
        const id = text(field(p, 'id'));
        const token = text(field(p, 'access_token'));
        if (!id || !token) continue;
        const tasks = field(p, 'tasks');
        const ig = field(p, 'instagram_business_account');
        pages.push({
          id,
          name: text(field(p, 'name')) || id,
          username: text(field(p, 'username')) || null,
          link: text(field(p, 'link')) || null,
          pictureUrl:
            text(field(field(field(p, 'picture'), 'data'), 'url')) || null,
          accessToken: token,
          // Without tasks (some business setups) assume yes: posting says.
          canPost: Array.isArray(tasks)
            ? tasks.includes('CREATE_CONTENT')
            : true,
          instagram: text(field(ig, 'id'))
            ? {
                id: text(field(ig, 'id')),
                username: text(field(ig, 'username')),
                name: text(field(ig, 'name')) || text(field(ig, 'username')),
                pictureUrl: text(field(ig, 'profile_picture_url')) || null,
              }
            : null,
        });
      }
      next = text(field(field(res.json, 'paging'), 'next')) || null;
    }
    return pages;
  }

  /** Checks a Page token still works. */
  async checkPage(pageToken: string, pageId: string): Promise<void> {
    await this.get(encodeURIComponent(pageId), {
      fields: 'id,name',
      access_token: pageToken,
    });
  }

  /** Checks an Instagram account is still reachable with its Page token. */
  async checkInstagram(pageToken: string, igUserId: string): Promise<void> {
    await this.get(
      encodeURIComponent(igUserId),
      { fields: 'id,username', access_token: pageToken },
      'Instagram',
    );
  }

  /** A link post on the Page: Facebook builds the card from the link's Open Graph tags. */
  async postToPage(
    pageToken: string,
    pageId: string,
    post: { message: string; link: string },
  ): Promise<{ externalId: string; url: string | null }> {
    const res = await this.http.request(
      `${GRAPH}/${encodeURIComponent(pageId)}/feed`,
      {
        form: {
          message: post.message,
          link: post.link,
          access_token: pageToken,
        },
      },
    );
    if (!res.ok) throw metaError(res, 'Facebook');
    const id = text(field(res.json, 'id'));
    if (!id) throw new SocialApiError('Facebook sent no post id.', 'temporary');
    return { externalId: id, url: `https://www.facebook.com/${id}` };
  }

  /**
   * An Instagram picture post: a media container from the picture's address
   * (Meta fetches it; JPEG), checked until Meta has processed it, then
   * published.
   */
  async postToInstagram(
    pageToken: string,
    igUserId: string,
    post: { imageUrl: string; caption: string },
  ): Promise<{ externalId: string; url: string | null }> {
    const user = encodeURIComponent(igUserId);
    const made = await this.http.request(`${GRAPH}/${user}/media`, {
      form: {
        image_url: post.imageUrl,
        caption: post.caption,
        access_token: pageToken,
      },
    });
    if (!made.ok) throw metaError(made, 'Instagram');
    const container = text(field(made.json, 'id'));
    if (!container) {
      throw new SocialApiError('Instagram sent no media id.', 'temporary');
    }
    await this.waitForContainer(pageToken, container);
    const published = await this.http.request(
      `${GRAPH}/${user}/media_publish`,
      {
        form: { creation_id: container, access_token: pageToken },
      },
    );
    if (!published.ok) throw metaError(published, 'Instagram');
    const id = text(field(published.json, 'id'));
    if (!id)
      throw new SocialApiError('Instagram sent no post id.', 'temporary');
    let url: string | null = null;
    try {
      const p = await this.get(
        encodeURIComponent(id),
        { fields: 'permalink', access_token: pageToken },
        'Instagram',
      );
      url = text(field(p, 'permalink')) || null;
    } catch {
      // Posted all the same; the link is a nicety.
    }
    return { externalId: id, url };
  }

  private async waitForContainer(token: string, container: string) {
    for (let i = 0; i < CONTAINER_CHECKS; i++) {
      const c = await this.get(
        encodeURIComponent(container),
        { fields: 'status_code,status', access_token: token },
        'Instagram',
      );
      const code = text(field(c, 'status_code'));
      if (code === 'FINISHED' || code === 'PUBLISHED') return;
      if (code === 'ERROR' || code === 'EXPIRED') {
        throw new SocialApiError(
          `Instagram couldn’t use the picture: ${clip(text(field(c, 'status')) || code)}`,
          'rejected',
        );
      }
      await this.sleep(CONTAINER_CHECK_MS);
    }
    throw new SocialApiError(
      'Instagram was still processing the picture. It will be tried again.',
      'temporary',
    );
  }

  private async get(
    path: string,
    query: Record<string, string>,
    what = 'Facebook',
  ) {
    const res = await this.http.request(
      `${GRAPH}/${path}?${new URLSearchParams(query).toString()}`,
    );
    if (!res.ok) throw metaError(res, what);
    return res.json;
  }
}

/// Graph API error codes worth waiting out.
const RATE_CODES = new Set([4, 17, 32, 341, 613]);
const TEMPORARY_CODES = new Set([1, 2]);
/// The token is no good (190), or the account or app lacks a permission:
/// connect again (accepting every permission) or fix the app.
const AUTH_CODES = new Set([102, 190, 10, 200, 210, 230]);
/// Meta's refusal of a Page post without the permissions: long, about
/// groups first, and broken up by stray backslashes.
const PAGE_POST_REFUSAL = /if posting to a page/i;
/// A permission named in Meta's text ("Requires instagram_content_publish …").
const PERMISSION_NAME = /\b(?:pages|instagram|business|publish)_[a-z_]+/;

/** Meta's { error: { message, code, error_subcode, is_transient } }. */
export function metaError(res: HttpAnswer, what: string): SocialApiError {
  const e = field(res.json, 'error');
  const code = Number(field(e, 'code'));
  const sub = Number(field(e, 'error_subcode'));
  const said =
    text(field(e, 'error_user_msg')) ||
    text(field(e, 'message')) ||
    `HTTP ${res.status}`;
  const message = PAGE_POST_REFUSAL.test(said)
    ? `${Number.isFinite(code) ? `(#${code}) ` : ''}Posting to a Page needs the pages_manage_posts and pages_read_engagement permissions, from someone whose Page role can create posts`
    : said.replace(/\s\\(?=\s)/g, '');
  let kind: SocialErrorKind = 'rejected';
  if (AUTH_CODES.has(code) || (code >= 200 && code <= 299)) kind = 'auth';
  else if (
    RATE_CODES.has(code) ||
    (code >= 80001 && code <= 80014) ||
    // Instagram: the account's daily publishing limit.
    (code === 9 && sub === 2207042)
  ) {
    kind = 'rate';
  } else if (
    // Codes 1 and 2 also come with a plain 400 for a bad request or app
    // setting (the "desktop app" one): only a server-side fault is worth
    // waiting out.
    (TEMPORARY_CODES.has(code) && res.status !== 400) ||
    field(e, 'is_transient') === true ||
    res.status >= 500
  ) {
    kind = 'temporary';
  } else if (res.status === 429) kind = 'rate';
  // A setting in the Meta app, not a passing fault: say which one.
  const hint = /configured as a desktop app/i.test(message)
    ? ' In Meta for Developers, open App settings › Advanced and set "Native or desktop app?" to No, then connect again.'
    : kind === 'auth' && code !== 190 && PERMISSION_NAME.test(message)
      ? ' Add any permission named here to the Meta app’s Facebook Login configuration if it’s missing.'
      : '';
  const shown = clip(message);
  return new SocialApiError(
    `${what}: ${shown}${hint && !/[.!?…]$/.test(shown) ? '.' : ''}${hint}`,
    kind,
    res.status,
    retryAfterMs(res.headers),
  );
}
