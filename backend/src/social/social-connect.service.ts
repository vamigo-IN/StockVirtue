import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SocialAccountStatus, SocialNetwork } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { SecretBoxService } from '../common/secret-box';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import { SocialClients } from './networks/clients';
import { SocialApiError } from './networks/http';
import { INSTAGRAM_POST_SCOPES, PAGE_POST_SCOPES } from './networks/meta';
import { BOT_TOKEN, channelRef } from './networks/telegram';
import { pkcePair } from './networks/x';
import {
  ConnectedAccount,
  SocialAccountsService,
  SocialAccountView,
} from './social-accounts.service';
import { ConnectSlug, NETWORK_RULES } from './social-config';
import { SocialSetupService } from './social-setup.service';

/// A sign-in must come back, and a pick be made, within this.
const STATE_TTL_SEC = 15 * 60;
const STATE_KEY = (state: string) => `social:connect:${state}`;
/** What the networks send back when the person said no (X, Meta, LinkedIn). */
const CANCELLED = new Set([
  'access_denied',
  'user_cancelled_login',
  'user_cancelled_authorize',
]);
const GRANT_KEY = (grant: string) => `social:grant:${grant}`;
const SIGN_IN_LABEL: Record<ConnectSlug, string> = {
  x: 'X',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
  threads: 'Threads',
};
const HTML_ENTITIES: Record<string, string> = {
  quot: '"',
  '#34': '"',
  apos: "'",
  '#39': "'",
  lt: '<',
  gt: '>',
  amp: '&',
};

/** Networks HTML-escape their error text (Scope &quot;…&quot;): plain text. */
function unescapeHtml(s: string): string {
  return s.replace(
    /&(quot|#34|apos|#39|lt|gt|amp);/g,
    (_, e: string) => HTML_ENTITIES[e],
  );
}

interface PendingSignIn {
  slug: ConnectSlug;
  staffId: string;
  /** X's PKCE verifier. */
  verifier?: string;
}

/** An account a sign-in may connect, as the portal lists it. */
export interface ConnectChoice {
  key: string;
  network: SocialNetwork;
  networkLabel: string;
  name: string;
  username: string | null;
  pictureUrl: string | null;
  /** Why it can't be picked (no permission to post), if so. */
  blocked: string | null;
  /** Already connected and working: picking it renews its sign-in. */
  connected: boolean;
}

export type ConnectResult =
  | { kind: 'connected'; accounts: SocialAccountView[] }
  | { kind: 'choose'; grant: string; choices: ConnectChoice[] };

interface StoredGrant {
  staffId: string;
  choices: (ConnectedAccount & { blocked: string | null })[];
}

const choiceKey = (a: { network: SocialNetwork; externalId: string }) =>
  `${a.network}:${a.externalId}`;

/**
 * Why a Meta sign-in can't post, when it lacks a permission posting needs
 * (null when it has them all, or Facebook wouldn't say).
 */
function notGranted(granted: Set<string> | null, need: string[]) {
  const missing = granted ? need.filter((s) => !granted.has(s)) : [];
  if (missing.length === 0) return null;
  const names =
    missing.length > 1
      ? `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`
      : missing[0];
  return `The sign-in didn’t include ${names}, which posting needs. Add ${missing.length > 1 ? 'them' : 'it'} to the Meta app’s Facebook Login configuration, then connect again and leave every permission on.`;
}

/** A found account as connect() takes it (without its pick note). */
function asAccount(c: ConnectedAccount): ConnectedAccount {
  return {
    network: c.network,
    externalId: c.externalId,
    name: c.name,
    username: c.username,
    pictureUrl: c.pictureUrl,
    profileUrl: c.profileUrl,
    credentials: c.credentials,
    tokenExpiresAt: c.tokenExpiresAt ? new Date(c.tokenExpiresAt) : null,
  };
}

/**
 * Connecting accounts from the portal. The portal asks for a sign-in
 * address (start), the person signs in on the network, the network sends
 * the browser back to /admin/connect/<network>, and that page hands the
 * code to `callback`. Signing in to Facebook or LinkedIn can offer several
 * accounts (Pages, linked Instagram accounts, company pages): those are
 * kept, sealed, for a few minutes until the person picks (`finish`).
 * Telegram has no sign-in: a bot token and a channel (`telegram`).
 */
@Injectable()
export class SocialConnectService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly secrets: SecretBoxService,
    private readonly setup: SocialSetupService,
    private readonly accounts: SocialAccountsService,
    private readonly clients: SocialClients,
  ) {}

  /** The network's sign-in address for this person. */
  async start(
    actor: StaffPrincipal,
    slug: ConnectSlug,
  ): Promise<{ url: string }> {
    const state = randomBytes(24).toString('base64url');
    const redirectUri = this.setup.redirectUri(slug);
    const pending: PendingSignIn = { slug, staffId: actor.staffId };
    let url: string;
    switch (slug) {
      case 'x': {
        const app = await this.setup.app('x');
        const { verifier, challenge } = pkcePair();
        pending.verifier = verifier;
        url = this.clients.x.authorizeUrl({
          app,
          redirectUri,
          state,
          challenge,
        });
        break;
      }
      case 'facebook': {
        const app = await this.setup.app('meta');
        url = this.clients.meta.authorizeUrl({ app, redirectUri, state });
        break;
      }
      case 'linkedin': {
        const app = await this.setup.app('linkedin');
        url = this.clients.linkedin.authorizeUrl({ app, redirectUri, state });
        break;
      }
      case 'threads': {
        const app = await this.setup.app('threads');
        url = this.clients.threads.authorizeUrl({ app, redirectUri, state });
        break;
      }
    }
    await this.redis.client.set(
      STATE_KEY(state),
      JSON.stringify(pending),
      'EX',
      STATE_TTL_SEC,
    );
    return { url };
  }

  /**
   * What the network sent back. The state must be one this person started
   * (once only); the code is swapped for tokens and the accounts found are
   * connected (one) or offered to pick from (several).
   */
  async callback(
    actor: StaffPrincipal,
    slug: ConnectSlug,
    p: {
      code?: string;
      state: string;
      error?: string;
      errorDescription?: string;
    },
    client: ClientInfo,
  ): Promise<ConnectResult> {
    const raw = await this.redis.client.getdel(STATE_KEY(p.state));
    if (!raw) {
      throw new BadRequestException(
        'This sign-in has expired or was already used. Start again from Social media.',
      );
    }
    const pending = JSON.parse(raw) as PendingSignIn;
    if (pending.slug !== slug) {
      throw new BadRequestException('This sign-in was for another network.');
    }
    if (pending.staffId !== actor.staffId) {
      throw new ForbiddenException(
        'This sign-in was started by someone else. Start again from Social media.',
      );
    }
    if (p.error || !p.code) {
      throw new BadRequestException(
        p.error && CANCELLED.has(p.error)
          ? 'The sign-in was cancelled, so nothing was connected.'
          : await this.refusal(slug, p.error, p.errorDescription),
      );
    }
    const redirectUri = this.setup.redirectUri(slug);
    const found = await this.guard(() =>
      this.discover(slug, p.code!, redirectUri, pending),
    );
    const usable = found.filter((f) => !f.blocked);
    if (found.length === 0) {
      throw new BadRequestException(
        slug === 'facebook'
          ? 'Your Facebook profile manages no Pages this app may use. When Facebook asks, choose the Pages (and Instagram accounts) to share, then try again.'
          : 'No account came back from the sign-in.',
      );
    }
    // One account and nothing to choose: connect it straight away.
    if (found.length === 1 && usable.length === 1 && slug !== 'facebook') {
      return {
        kind: 'connected',
        accounts: [
          await this.accounts.connect(actor, asAccount(usable[0]), client),
        ],
      };
    }
    const grant = randomBytes(18).toString('base64url');
    const stored: StoredGrant = { staffId: actor.staffId, choices: found };
    await this.redis.client.set(
      GRANT_KEY(grant),
      this.secrets.seal(JSON.stringify(stored), 'social-account'),
      'EX',
      STATE_TTL_SEC,
    );
    return { kind: 'choose', grant, choices: await this.choices(found) };
  }

  /** Connects the accounts picked from a sign-in. */
  async finish(
    actor: StaffPrincipal,
    grant: string,
    picks: string[],
    client: ClientInfo,
  ): Promise<{ accounts: SocialAccountView[] }> {
    const sealed = await this.redis.client.getdel(GRANT_KEY(grant));
    if (!sealed) {
      throw new BadRequestException(
        'This sign-in has expired. Start again from Social media.',
      );
    }
    const stored = JSON.parse(
      this.secrets.open(sealed, 'social-account'),
    ) as StoredGrant;
    if (stored.staffId !== actor.staffId) {
      throw new ForbiddenException('This sign-in was started by someone else.');
    }
    const wanted = new Set(picks);
    const chosen = stored.choices.filter(
      (c) => wanted.has(choiceKey(c)) && !c.blocked,
    );
    if (chosen.length === 0) {
      throw new BadRequestException('Pick at least one account to connect.');
    }
    const accounts: SocialAccountView[] = [];
    for (const c of chosen) {
      // Dates came back from JSON as strings.
      accounts.push(await this.accounts.connect(actor, asAccount(c), client));
    }
    return { accounts };
  }

  /** A Telegram channel: checks the bot may post there, then connects it. */
  async telegram(
    actor: StaffPrincipal,
    p: { botToken: string; channel: string },
    client: ClientInfo,
  ): Promise<SocialAccountView> {
    const token = p.botToken.trim();
    if (!BOT_TOKEN.test(token)) {
      throw new BadRequestException(
        'That isn’t a bot token. @BotFather gives it as numbers, a colon and a long code.',
      );
    }
    const chat = channelRef(p.channel);
    if (!chat) {
      throw new BadRequestException(
        'Enter the channel as @name, its t.me address, or its numeric id.',
      );
    }
    const found = await this.guard(() =>
      this.clients.telegram.verify(token, chat),
    );
    return this.accounts.connect(
      actor,
      {
        network: SocialNetwork.TELEGRAM,
        externalId: found.chatId,
        name: found.title,
        username: found.username,
        pictureUrl: null,
        profileUrl: found.username ? `https://t.me/${found.username}` : null,
        credentials: { accessToken: token },
        tokenExpiresAt: null,
      },
      client,
    );
  }

  /** Why the network wouldn't sign the person in, and what to do about it. */
  private async refusal(
    slug: ConnectSlug,
    error?: string,
    description?: string,
  ): Promise<string> {
    const said = description
      ? unescapeHtml(description).replace(/\s+/g, ' ').trim().slice(0, 300)
      : '';
    const what = `${SIGN_IN_LABEL[slug]} didn’t sign you in${said ? `: ${said}` : ''}`;
    let advice = '';
    // LinkedIn refuses the whole sign-in when the app lacks one permission.
    if (
      slug === 'linkedin' &&
      (error === 'unauthorized_scope_error' ||
        /not authorized for your application/i.test(said))
    ) {
      const app = await this.setup.app('linkedin');
      advice = app.organizations
        ? ' Company pages need an app that LinkedIn has approved for its Community Management API. Until then, switch off Company pages under Developer apps › LinkedIn to post as your own profile.'
        : ' In the LinkedIn Developer Portal, add the products Sign In with LinkedIn using OpenID Connect and Share on LinkedIn to the app.';
    }
    return `${what}${/[.!?…]$/.test(what) ? '' : '.'}${advice}`;
  }

  /** Network errors as answers the portal can show. */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof SocialApiError)) throw err;
      if (err.kind === 'temporary' || err.kind === 'rate') {
        const m = err.message.trim();
        throw new ServiceUnavailableException(
          `${/[.!?…]$/.test(m) ? m : `${m}.`} Try again in a moment.`,
        );
      }
      throw new BadRequestException(err.message);
    }
  }

  /** The accounts a sign-in can connect. */
  private async discover(
    slug: ConnectSlug,
    code: string,
    redirectUri: string,
    pending: PendingSignIn,
  ): Promise<(ConnectedAccount & { blocked: string | null })[]> {
    switch (slug) {
      case 'x': {
        const app = await this.setup.app('x');
        const t = await this.clients.x.exchange({
          app,
          code,
          redirectUri,
          verifier: pending.verifier ?? '',
        });
        const me = await this.clients.x.me(t.accessToken);
        return [
          {
            network: SocialNetwork.X,
            externalId: me.id,
            name: me.name,
            username: me.username,
            pictureUrl: me.pictureUrl,
            profileUrl: `https://x.com/${encodeURIComponent(me.username)}`,
            credentials: {
              accessToken: t.accessToken,
              refreshToken: t.refreshToken,
            },
            tokenExpiresAt: t.expiresAt,
            blocked: t.refreshToken
              ? null
              : 'X didn’t allow offline access, so the sign-in would stop after two hours. Check the app’s settings and connect again.',
          },
        ];
      }
      case 'facebook': {
        const app = await this.setup.app('meta');
        const user = await this.clients.meta.exchange({
          app,
          code,
          redirectUri,
        });
        const pages = await this.clients.meta.pages(user.accessToken);
        // Posting fails later without these: say so now, while connecting.
        const granted = await this.clients.meta.grantedScopes(
          app,
          user.accessToken,
        );
        const pageLacks = notGranted(granted, PAGE_POST_SCOPES);
        const instagramLacks = notGranted(granted, INSTAGRAM_POST_SCOPES);
        const out: (ConnectedAccount & { blocked: string | null })[] = [];
        for (const pg of pages) {
          const role = pg.canPost
            ? null
            : 'Your role on this Page doesn’t include creating posts.';
          out.push({
            network: SocialNetwork.FACEBOOK,
            externalId: pg.id,
            name: pg.name,
            username: pg.username,
            pictureUrl: pg.pictureUrl,
            profileUrl: pg.link ?? `https://www.facebook.com/${pg.id}`,
            credentials: { accessToken: pg.accessToken },
            tokenExpiresAt: null,
            blocked: pageLacks ?? role,
          });
          if (pg.instagram && app.instagram) {
            out.push({
              network: SocialNetwork.INSTAGRAM,
              externalId: pg.instagram.id,
              name: pg.instagram.name || pg.instagram.username,
              username: pg.instagram.username,
              pictureUrl: pg.instagram.pictureUrl,
              profileUrl: pg.instagram.username
                ? `https://www.instagram.com/${encodeURIComponent(pg.instagram.username)}/`
                : null,
              // Instagram posts go through the linked Page's token.
              credentials: { accessToken: pg.accessToken },
              tokenExpiresAt: null,
              blocked: instagramLacks ?? role,
            });
          }
        }
        return out;
      }
      case 'linkedin': {
        const app = await this.setup.app('linkedin');
        const t = await this.clients.linkedin.exchange({
          app,
          code,
          redirectUri,
        });
        const credentials = {
          accessToken: t.accessToken,
          refreshToken: t.refreshToken,
          refreshExpiresAt: t.refreshExpiresAt?.toISOString() ?? null,
        };
        const me = await this.clients.linkedin.me(t.accessToken);
        const authors = [me];
        if (app.organizations) {
          authors.push(
            ...(await this.clients.linkedin.organizations(t.accessToken)),
          );
        }
        return authors.map((a) => ({
          network: SocialNetwork.LINKEDIN,
          externalId: a.urn,
          name: a.name,
          username: a.username,
          pictureUrl: a.pictureUrl,
          profileUrl: a.profileUrl,
          credentials,
          tokenExpiresAt: t.expiresAt,
          blocked: null,
        }));
      }
      case 'threads': {
        const app = await this.setup.app('threads');
        const t = await this.clients.threads.exchange({
          app,
          code,
          redirectUri,
        });
        const me = await this.clients.threads.me(t.accessToken);
        return [
          {
            network: SocialNetwork.THREADS,
            externalId: me.id || t.userId,
            name: me.name || me.username,
            username: me.username,
            pictureUrl: me.pictureUrl,
            profileUrl: me.username
              ? `https://www.threads.net/@${encodeURIComponent(me.username)}`
              : null,
            credentials: { accessToken: t.accessToken },
            tokenExpiresAt: t.expiresAt,
            blocked: null,
          },
        ];
      }
    }
  }

  private async choices(
    found: (ConnectedAccount & { blocked: string | null })[],
  ): Promise<ConnectChoice[]> {
    const existing = await this.prisma.socialAccount.findMany({
      where: {
        OR: found.map((f) => ({
          network: f.network,
          externalId: f.externalId,
        })),
        status: SocialAccountStatus.ACTIVE,
      },
      select: { network: true, externalId: true },
    });
    const active = new Set(existing.map(choiceKey));
    return found.map((f) => ({
      key: choiceKey(f),
      network: f.network,
      networkLabel: NETWORK_RULES[f.network].label,
      name: f.name,
      username: f.username,
      pictureUrl: f.pictureUrl,
      blocked: f.blocked,
      connected: active.has(choiceKey(f)),
    }));
  }
}
