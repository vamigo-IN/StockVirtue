import { createHash, randomBytes } from 'node:crypto';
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
 * X (formerly Twitter), API v2 with OAuth 2.0 (authorization code + PKCE).
 * Access tokens last two hours; offline.access gives a refresh token, which
 * X replaces on every refresh. X bills API posts from prepaid credits.
 */
const AUTHORIZE = 'https://x.com/i/oauth2/authorize';
const API = 'https://api.x.com';
export const X_SCOPES = [
  'tweet.read',
  'tweet.write',
  'users.read',
  'offline.access',
];

export interface XApp {
  clientId: string;
  /** Blank for a public client. */
  clientSecret: string;
}

export interface XTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

export interface XProfile {
  id: string;
  name: string;
  username: string;
  pictureUrl: string | null;
}

/** A PKCE verifier and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export class XClient {
  constructor(private readonly http: SocialHttp) {}

  authorizeUrl(p: {
    app: XApp;
    redirectUri: string;
    state: string;
    challenge: string;
  }): string {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: p.app.clientId,
      redirect_uri: p.redirectUri,
      scope: X_SCOPES.join(' '),
      state: p.state,
      code_challenge: p.challenge,
      code_challenge_method: 'S256',
    });
    return `${AUTHORIZE}?${q.toString()}`;
  }

  async exchange(p: {
    app: XApp;
    code: string;
    redirectUri: string;
    verifier: string;
  }): Promise<XTokens> {
    return this.token(p.app, {
      grant_type: 'authorization_code',
      code: p.code,
      redirect_uri: p.redirectUri,
      code_verifier: p.verifier,
    });
  }

  async refresh(app: XApp, refreshToken: string): Promise<XTokens> {
    return this.token(app, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  }

  private async token(
    app: XApp,
    form: Record<string, string>,
  ): Promise<XTokens> {
    const headers: Record<string, string> = {};
    if (app.clientSecret) {
      const basic = Buffer.from(
        `${encodeURIComponent(app.clientId)}:${encodeURIComponent(app.clientSecret)}`,
      ).toString('base64');
      headers.authorization = `Basic ${basic}`;
    }
    const res = await this.http.request(`${API}/2/oauth2/token`, {
      headers,
      form: { ...form, client_id: app.clientId },
    });
    if (!res.ok) throw xError(res, 'X sign-in');
    const accessToken = text(field(res.json, 'access_token'));
    if (!accessToken) {
      throw new SocialApiError('X sent no access token.', 'temporary');
    }
    return {
      accessToken,
      refreshToken: text(field(res.json, 'refresh_token')) || null,
      expiresAt: expiresIn(field(res.json, 'expires_in')),
    };
  }

  async me(accessToken: string): Promise<XProfile> {
    const res = await this.http.request(
      `${API}/2/users/me?user.fields=profile_image_url`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) throw xError(res, 'X');
    const data = field(res.json, 'data');
    const id = text(field(data, 'id'));
    if (!id) throw new SocialApiError('X sent no account.', 'temporary');
    return {
      id,
      name: text(field(data, 'name')) || text(field(data, 'username')),
      username: text(field(data, 'username')),
      pictureUrl: text(field(data, 'profile_image_url')) || null,
    };
  }

  /** Posts `body`; its link becomes a card from the page's Open Graph tags. */
  async post(
    accessToken: string,
    body: string,
    username: string | null,
  ): Promise<{ externalId: string; url: string | null }> {
    const res = await this.http.request(`${API}/2/tweets`, {
      headers: { authorization: `Bearer ${accessToken}` },
      json: { text: body },
    });
    if (!res.ok) throw xError(res, 'X');
    const id = text(field(field(res.json, 'data'), 'id'));
    if (!id) throw new SocialApiError('X sent no post id.', 'temporary');
    return {
      externalId: id,
      url: username
        ? `https://x.com/${encodeURIComponent(username)}/status/${id}`
        : `https://x.com/i/web/status/${id}`,
    };
  }
}

/** X's error answers: { title, detail } (v2), { errors: [{ message }] } or OAuth's { error_description }. */
export function xError(res: HttpAnswer, what: string): SocialApiError {
  const errors = field(res.json, 'errors');
  const message =
    text(field(res.json, 'detail')) ||
    text(field(res.json, 'error_description')) ||
    (Array.isArray(errors) ? text(field(errors[0], 'message')) : '') ||
    text(field(res.json, 'title')) ||
    text(field(res.json, 'error')) ||
    `HTTP ${res.status}`;
  let kind = kindForStatus(res.status);
  const oauth = text(field(res.json, 'error'));
  // A refresh token that no longer works, or an app whose access was cut.
  if (oauth === 'invalid_grant' || oauth === 'invalid_client') kind = 'auth';
  // Out of prepaid credits: posting stops until they are topped up.
  if (res.status === 402) kind = 'rejected';
  return new SocialApiError(
    `${what}: ${clip(message)}`,
    kind,
    res.status,
    retryAfterMs(res.headers),
  );
}
