import {
  clip,
  expiresIn,
  field,
  kindForStatus,
  retryAfterMs,
  SocialApiError,
  SocialHttp,
  text,
  type HttpAnswer,
} from './http';

/**
 * LinkedIn: a member's own profile (Share on LinkedIn, w_member_social), or
 * company pages they administer (Community Management API,
 * w_organization_social, which LinkedIn must approve for the app). Access
 * tokens last 60 days; only apps LinkedIn has approved for it get refresh
 * tokens, so others are connected again before then.
 *
 * The Posts API doesn't read the linked page: the card's title, description
 * and picture are sent with the post (the picture uploaded first).
 */
const AUTHORIZE = 'https://www.linkedin.com/oauth/v2/authorization';
const TOKEN = 'https://www.linkedin.com/oauth/v2/accessToken';
const API = 'https://api.linkedin.com';
/// LinkedIn's versioned API (YYYYMM); each version works for at least a year.
export const LINKEDIN_VERSION = '202609';

/// An app with Sign In with LinkedIn using OpenID Connect and Share on
/// LinkedIn: the member's own profile.
export const MEMBER_SCOPES = ['openid', 'profile', 'w_member_social'];
/// An app with the Community Management API, which LinkedIn gives only to
/// an app with no other product (so no OpenID Connect): company pages and
/// the member's own profile, the member read with r_basicprofile.
export const ORGANIZATION_SCOPES = [
  'r_basicprofile',
  'w_member_social',
  'w_organization_social',
  'rw_organization_admin',
];
/// Page roles that may post as the page.
const POSTING_ROLES = new Set(['ADMINISTRATOR', 'CONTENT_ADMINISTRATOR']);

export interface LinkedInApp {
  clientId: string;
  clientSecret: string;
  organizations: boolean;
}

export interface LinkedInTokens {
  accessToken: string;
  expiresAt: Date | null;
  refreshToken: string | null;
  refreshExpiresAt: Date | null;
}

export interface LinkedInAuthor {
  /** urn:li:person:… or urn:li:organization:… */
  urn: string;
  name: string;
  username: string | null;
  pictureUrl: string | null;
  profileUrl: string | null;
}

const versioned = (token: string) => ({
  authorization: `Bearer ${token}`,
  'linkedin-version': LINKEDIN_VERSION,
  'x-restli-protocol-version': '2.0.0',
});

export class LinkedInClient {
  constructor(private readonly http: SocialHttp) {}

  authorizeUrl(p: { app: LinkedInApp; redirectUri: string; state: string }) {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: p.app.clientId,
      redirect_uri: p.redirectUri,
      state: p.state,
      scope: (p.app.organizations ? ORGANIZATION_SCOPES : MEMBER_SCOPES).join(
        ' ',
      ),
    });
    return `${AUTHORIZE}?${q.toString()}`;
  }

  async exchange(p: {
    app: LinkedInApp;
    code: string;
    redirectUri: string;
  }): Promise<LinkedInTokens> {
    return this.token({
      grant_type: 'authorization_code',
      code: p.code,
      redirect_uri: p.redirectUri,
      client_id: p.app.clientId,
      client_secret: p.app.clientSecret,
    });
  }

  async refresh(app: LinkedInApp, refreshToken: string) {
    return this.token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: app.clientId,
      client_secret: app.clientSecret,
    });
  }

  private async token(form: Record<string, string>): Promise<LinkedInTokens> {
    const res = await this.http.request(TOKEN, { form });
    if (!res.ok) throw linkedInError(res, 'LinkedIn sign-in');
    const accessToken = text(field(res.json, 'access_token'));
    if (!accessToken) {
      throw new SocialApiError('LinkedIn sent no access token.', 'temporary');
    }
    return {
      accessToken,
      expiresAt: expiresIn(field(res.json, 'expires_in')),
      refreshToken: text(field(res.json, 'refresh_token')) || null,
      refreshExpiresAt: expiresIn(field(res.json, 'refresh_token_expires_in')),
    };
  }

  /**
   * The signed-in member: OpenID Connect's userinfo, or for a company pages
   * app (no OpenID Connect, so LinkedIn refuses userinfo with a 403) the
   * basic profile.
   */
  async me(token: string): Promise<LinkedInAuthor> {
    const res = await this.http.request(`${API}/v2/userinfo`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.status === 403) return this.basicProfile(token);
    if (!res.ok) throw linkedInError(res, 'LinkedIn');
    const sub = text(field(res.json, 'sub'));
    if (!sub)
      throw new SocialApiError('LinkedIn sent no member id.', 'temporary');
    return {
      urn: `urn:li:person:${sub}`,
      name: text(field(res.json, 'name')) || 'LinkedIn member',
      username: null,
      pictureUrl: text(field(res.json, 'picture')) || null,
      profileUrl: null,
    };
  }

  /** The signed-in member from the basic profile (r_basicprofile). */
  private async basicProfile(token: string): Promise<LinkedInAuthor> {
    const res = await this.http.request(`${API}/v2/me`, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-restli-protocol-version': '2.0.0',
      },
    });
    if (!res.ok) throw linkedInError(res, 'LinkedIn');
    const id = text(field(res.json, 'id'));
    if (!id)
      throw new SocialApiError('LinkedIn sent no member id.', 'temporary');
    const vanity = text(field(res.json, 'vanityName'));
    const name = [
      text(field(res.json, 'localizedFirstName')),
      text(field(res.json, 'localizedLastName')),
    ]
      .filter(Boolean)
      .join(' ');
    return {
      urn: `urn:li:person:${id}`,
      name: name || 'LinkedIn member',
      username: vanity || null,
      pictureUrl: null,
      profileUrl: vanity
        ? `https://www.linkedin.com/in/${encodeURIComponent(vanity)}/`
        : null,
    };
  }

  /** Company pages the member may post as (needs the organization scopes). */
  async organizations(token: string): Promise<LinkedInAuthor[]> {
    const res = await this.http.request(
      `${API}/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100`,
      { headers: versioned(token) },
    );
    if (!res.ok) throw linkedInError(res, 'LinkedIn');
    const urns = new Set<string>();
    const elements = field(res.json, 'elements');
    for (const e of Array.isArray(elements) ? elements : []) {
      const org = text(field(e, 'organization'));
      if (org && POSTING_ROLES.has(text(field(e, 'role')))) urns.add(org);
    }
    const out: LinkedInAuthor[] = [];
    for (const urn of urns) {
      const id = urn.split(':').pop()!;
      const o = await this.http.request(
        `${API}/rest/organizations/${encodeURIComponent(id)}`,
        { headers: versioned(token) },
      );
      const vanity = o.ok ? text(field(o.json, 'vanityName')) : '';
      out.push({
        urn,
        name: (o.ok && text(field(o.json, 'localizedName'))) || `Page ${id}`,
        username: vanity || null,
        pictureUrl: null,
        profileUrl: vanity
          ? `https://www.linkedin.com/company/${encodeURIComponent(vanity)}`
          : null,
      });
    }
    return out;
  }

  /** Uploads a picture for `owner`; its image URN, for a card's thumbnail. */
  async uploadImage(
    token: string,
    owner: string,
    bytes: Uint8Array,
  ): Promise<string> {
    const init = await this.http.request(
      `${API}/rest/images?action=initializeUpload`,
      {
        headers: versioned(token),
        json: { initializeUploadRequest: { owner } },
      },
    );
    if (!init.ok) throw linkedInError(init, 'LinkedIn');
    const value = field(init.json, 'value');
    const uploadUrl = text(field(value, 'uploadUrl'));
    const image = text(field(value, 'image'));
    if (!uploadUrl || !image) {
      throw new SocialApiError('LinkedIn sent no upload address.', 'temporary');
    }
    const put = await this.http.request(uploadUrl, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}` },
      bytes,
    });
    if (!put.ok) throw linkedInError(put, 'LinkedIn');
    return image;
  }

  /** An article post: the commentary plus a card for the story. */
  async post(
    token: string,
    p: {
      author: string;
      commentary: string;
      source: string;
      title: string;
      description: string;
      thumbnail: string | null;
    },
  ): Promise<{ externalId: string; url: string | null }> {
    const res = await this.http.request(`${API}/rest/posts`, {
      headers: versioned(token),
      json: {
        author: p.author,
        commentary: p.commentary,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        content: {
          article: {
            source: p.source,
            title: p.title.slice(0, 400),
            description: p.description.slice(0, 4000),
            ...(p.thumbnail ? { thumbnail: p.thumbnail } : {}),
          },
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      },
    });
    if (!res.ok) throw linkedInError(res, 'LinkedIn');
    const urn =
      res.headers.get('x-restli-id') ?? text(field(res.json, 'id')) ?? '';
    if (!urn)
      throw new SocialApiError('LinkedIn sent no post id.', 'temporary');
    return {
      externalId: urn,
      url: `https://www.linkedin.com/feed/update/${encodeURIComponent(urn)}/`,
    };
  }
}

/** LinkedIn's { status, serviceErrorCode, code, message } and OAuth's { error_description }. */
export function linkedInError(res: HttpAnswer, what: string): SocialApiError {
  const message =
    text(field(res.json, 'message')) ||
    text(field(res.json, 'error_description')) ||
    text(field(res.json, 'error')) ||
    `HTTP ${res.status}`;
  let kind = kindForStatus(res.status);
  const code = text(field(res.json, 'code'));
  const oauth = text(field(res.json, 'error'));
  // A missing permission (scope not granted, or no longer an admin of the
  // page) or a sign-in that ran out: connect again.
  if (
    res.status === 403 ||
    code === 'EXPIRED_ACCESS_TOKEN' ||
    code === 'REVOKED_ACCESS_TOKEN' ||
    oauth === 'invalid_grant'
  ) {
    kind = 'auth';
  }
  // 426: the API version above is no longer served (a code update is due).
  if (res.status === 426) kind = 'rejected';
  return new SocialApiError(
    `${what}: ${clip(message)}`,
    kind,
    res.status,
    retryAfterMs(res.headers),
  );
}
