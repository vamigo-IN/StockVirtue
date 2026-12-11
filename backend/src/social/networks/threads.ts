import {
  clip,
  expiresIn,
  field,
  idText,
  realSleep,
  SocialApiError,
  SocialHttp,
  text,
  type Sleep,
} from './http';
import { metaError } from './meta';

/**
 * Threads, through the Threads app inside the Meta app (its own app id and
 * secret). Long-lived tokens last 60 days and are refreshed before then
 * (a token must be at least a day old to refresh). A text post can carry
 * a link (shown as a card) and one topic tag.
 */
const AUTHORIZE = 'https://threads.net/oauth/authorize';
const GRAPH = 'https://graph.threads.net';
const API = `${GRAPH}/v1.0`;
export const THREADS_SCOPES = ['threads_basic', 'threads_content_publish'];

const CONTAINER_CHECKS = 10;
const CONTAINER_CHECK_MS = 2_000;

export interface ThreadsApp {
  appId: string;
  appSecret: string;
}

export interface ThreadsProfile {
  id: string;
  username: string;
  name: string;
  pictureUrl: string | null;
}

/** Threads' topic tags: no periods or ampersands, 1–50 characters. */
export function topicTag(tag: string | undefined): string | undefined {
  const t = (tag ?? '').replace(/[.&]/g, '').slice(0, 50);
  return t || undefined;
}

export class ThreadsClient {
  constructor(
    private readonly http: SocialHttp,
    private readonly sleep: Sleep = realSleep,
  ) {}

  authorizeUrl(p: { app: ThreadsApp; redirectUri: string; state: string }) {
    const q = new URLSearchParams({
      client_id: p.app.appId,
      redirect_uri: p.redirectUri,
      scope: THREADS_SCOPES.join(','),
      response_type: 'code',
      state: p.state,
    });
    return `${AUTHORIZE}?${q.toString()}`;
  }

  /** The sign-in code → a long-lived (60-day) token and the user id. */
  async exchange(p: {
    app: ThreadsApp;
    code: string;
    redirectUri: string;
  }): Promise<{ accessToken: string; userId: string; expiresAt: Date | null }> {
    const short = await this.http.request(`${GRAPH}/oauth/access_token`, {
      form: {
        client_id: p.app.appId,
        client_secret: p.app.appSecret,
        grant_type: 'authorization_code',
        redirect_uri: p.redirectUri,
        code: p.code,
      },
    });
    if (!short.ok) throw metaError(short, 'Threads sign-in');
    const shortToken = text(field(short.json, 'access_token'));
    const userId = idText(field(short.json, 'user_id'));
    if (!shortToken) {
      throw new SocialApiError('Threads sent no access token.', 'temporary');
    }
    const long = await this.http.request(
      `${GRAPH}/access_token?${new URLSearchParams({
        grant_type: 'th_exchange_token',
        client_secret: p.app.appSecret,
        access_token: shortToken,
      }).toString()}`,
    );
    if (!long.ok) throw metaError(long, 'Threads sign-in');
    return {
      accessToken: text(field(long.json, 'access_token')) || shortToken,
      userId,
      expiresAt: expiresIn(field(long.json, 'expires_in')),
    };
  }

  /** A fresh 60 days for a long-lived token that is at least a day old. */
  async refresh(token: string) {
    const res = await this.http.request(
      `${GRAPH}/refresh_access_token?${new URLSearchParams({
        grant_type: 'th_refresh_token',
        access_token: token,
      }).toString()}`,
    );
    if (!res.ok) throw metaError(res, 'Threads');
    const accessToken = text(field(res.json, 'access_token'));
    if (!accessToken) {
      throw new SocialApiError('Threads sent no access token.', 'temporary');
    }
    return { accessToken, expiresAt: expiresIn(field(res.json, 'expires_in')) };
  }

  async me(token: string): Promise<ThreadsProfile> {
    const res = await this.http.request(
      `${API}/me?${new URLSearchParams({
        fields: 'id,username,name,threads_profile_picture_url',
        access_token: token,
      }).toString()}`,
    );
    if (!res.ok) throw metaError(res, 'Threads');
    const id = text(field(res.json, 'id'));
    if (!id) throw new SocialApiError('Threads sent no account.', 'temporary');
    const username = text(field(res.json, 'username'));
    return {
      id,
      username,
      name: text(field(res.json, 'name')) || username,
      pictureUrl: text(field(res.json, 'threads_profile_picture_url')) || null,
    };
  }

  /** A text post with the story's link as its card and one topic tag. */
  async post(
    token: string,
    userId: string,
    p: { text: string; link: string; topic?: string },
  ): Promise<{ externalId: string; url: string | null }> {
    const user = encodeURIComponent(userId);
    const made = await this.http.request(`${API}/${user}/threads`, {
      form: {
        media_type: 'TEXT',
        text: p.text,
        link_attachment: p.link,
        topic_tag: topicTag(p.topic),
        access_token: token,
      },
    });
    if (!made.ok) throw metaError(made, 'Threads');
    const container = text(field(made.json, 'id'));
    if (!container) {
      throw new SocialApiError('Threads sent no media id.', 'temporary');
    }
    await this.waitForContainer(token, container);
    const published = await this.http.request(
      `${API}/${user}/threads_publish`,
      {
        form: { creation_id: container, access_token: token },
      },
    );
    if (!published.ok) throw metaError(published, 'Threads');
    const id = text(field(published.json, 'id'));
    if (!id) throw new SocialApiError('Threads sent no post id.', 'temporary');
    let url: string | null = null;
    const link = await this.http.request(
      `${API}/${encodeURIComponent(id)}?${new URLSearchParams({
        fields: 'permalink',
        access_token: token,
      }).toString()}`,
    );
    if (link.ok) url = text(field(link.json, 'permalink')) || null;
    return { externalId: id, url };
  }

  private async waitForContainer(token: string, container: string) {
    for (let i = 0; i < CONTAINER_CHECKS; i++) {
      const res = await this.http.request(
        `${API}/${encodeURIComponent(container)}?${new URLSearchParams({
          fields: 'status,error_message',
          access_token: token,
        }).toString()}`,
      );
      if (!res.ok) throw metaError(res, 'Threads');
      const status = text(field(res.json, 'status'));
      if (status === 'FINISHED' || status === 'PUBLISHED') return;
      if (status === 'ERROR' || status === 'EXPIRED') {
        throw new SocialApiError(
          `Threads couldn’t make the post: ${clip(text(field(res.json, 'error_message')) || status)}`,
          'rejected',
        );
      }
      await this.sleep(CONTAINER_CHECK_MS);
    }
    throw new SocialApiError(
      'Threads was still preparing the post. It will be tried again.',
      'temporary',
    );
  }
}
