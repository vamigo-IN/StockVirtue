import { Injectable } from '@nestjs/common';
import { createHash, createSign } from 'node:crypto';
import {
  SEARCH_CONSOLE_SCOPE,
  ServiceAccountKey,
} from './search-console-config';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const INSPECT_URL =
  'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
const TIMEOUT_MS = 20_000;

export type SearchConsoleErrorKind =
  /** The setup needs fixing: the key, the API switched off, no access to the property. */
  | 'setup'
  /** Google's limit is reached. */
  | 'quota'
  /** Google or the network failed: try again later. */
  | 'temporary'
  /** This one page can't be inspected. */
  | 'page';

export class SearchConsoleError extends Error {
  constructor(
    message: string,
    readonly kind: SearchConsoleErrorKind,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'SearchConsoleError';
  }
}

/** What Google knows about a page (URL Inspection's index status). */
export interface Inspection {
  /** On Google: verdict PASS. */
  indexed: boolean;
  verdict: string | null;
  coverageState: string | null;
  indexingState: string | null;
  pageFetchState: string | null;
  robotsTxtState: string | null;
  googleCanonical: string | null;
  lastCrawlAt: Date | null;
  /** The page's report in Search Console. */
  link: string | null;
}

const text = (v: unknown, max = 500): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

/** Google's own words, one line, kept short. */
const said = (message: string) =>
  message.replace(/\s+/g, ' ').trim().slice(0, 300);

/**
 * Search Console's URL Inspection API, signed in as a service account: a
 * JWT signed with its key buys an hour-long access token (kept per key),
 * which asks Google what it knows about one page at a time.
 */
@Injectable()
export class GoogleSearchConsole {
  /** The HTTP client (tests swap it). */
  fetch: typeof fetch = (input, init) => fetch(input, init);

  private readonly tokens = new Map<
    string,
    { token: string; expiresAt: number }
  >();

  /** Drop the kept access tokens (the key changed). */
  forget(): void {
    this.tokens.clear();
  }

  async inspect(
    key: ServiceAccountKey,
    property: string,
    pageUrl: string,
  ): Promise<Inspection> {
    const ask = async () =>
      this.request(INSPECT_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await this.token(key)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          inspectionUrl: pageUrl,
          siteUrl: property,
          languageCode: 'en-US',
        }),
      });
    let res = await ask();
    if (res.status === 401) {
      // The token expired early or was revoked: once more with a new one.
      this.tokens.delete(keyId(key));
      res = await ask();
    }
    const body = await readJson(res);
    if (!res.ok) {
      throw inspectError(res.status, body, property, key.clientEmail);
    }
    const result = obj(obj(body).inspectionResult);
    const index = obj(result.indexStatusResult);
    const verdict = text(index.verdict, 40);
    const crawled = text(index.lastCrawlTime, 40);
    const crawledAt = crawled ? new Date(crawled) : null;
    return {
      indexed: verdict === 'PASS' || verdict === 'PARTIAL',
      verdict,
      coverageState: text(index.coverageState, 200),
      indexingState: text(index.indexingState, 60),
      pageFetchState: text(index.pageFetchState, 60),
      robotsTxtState: text(index.robotsTxtState, 60),
      googleCanonical: text(index.googleCanonical, 1000),
      lastCrawlAt:
        crawledAt && !Number.isNaN(crawledAt.getTime()) ? crawledAt : null,
      link: text(result.inspectionResultLink, 1000),
    };
  }

  /** An access token for the key: kept until a minute before it expires. */
  private async token(key: ServiceAccountKey): Promise<string> {
    const id = keyId(key);
    const kept = this.tokens.get(id);
    if (kept && kept.expiresAt > Date.now() + 60_000) return kept.token;

    const iat = Math.floor(Date.now() / 1000);
    const encode = (part: object) =>
      Buffer.from(JSON.stringify(part)).toString('base64url');
    const unsigned = `${encode({
      alg: 'RS256',
      typ: 'JWT',
      ...(key.privateKeyId ? { kid: key.privateKeyId } : {}),
    })}.${encode({
      iss: key.clientEmail,
      scope: SEARCH_CONSOLE_SCOPE,
      aud: TOKEN_URL,
      iat,
      exp: iat + 3600,
    })}`;
    let signature: string;
    try {
      signature = createSign('RSA-SHA256')
        .update(unsigned)
        .sign(key.privateKey)
        .toString('base64url');
    } catch {
      throw new SearchConsoleError(
        'The service account key can’t sign in. Download a new JSON key and paste it.',
        'setup',
      );
    }
    const res = await this.request(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }).toString(),
    });
    const body = obj(await readJson(res));
    const token = text(body.access_token, 4096);
    if (!res.ok || !token) {
      if (res.status === 429 || res.status >= 500) {
        throw new SearchConsoleError(
          'Google’s sign-in service didn’t answer. Checks try again shortly.',
          'temporary',
          res.status,
        );
      }
      const why = text(body.error_description) ?? text(body.error) ?? '';
      throw new SearchConsoleError(
        `Google refused the service account key${why ? ` (${said(why)})` : ''}. If the key was deleted in Google Cloud, make a new JSON key and paste it.`,
        'setup',
        res.status,
      );
    }
    const seconds =
      typeof body.expires_in === 'number' && body.expires_in > 0
        ? body.expires_in
        : 3600;
    this.tokens.set(id, { token, expiresAt: Date.now() + seconds * 1000 });
    return token;
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new SearchConsoleError(
        'Google couldn’t be reached. Checks try again shortly.',
        'temporary',
      );
    }
  }
}

/** One kept token per key, without keeping the key itself as the name. */
function keyId(key: ServiceAccountKey): string {
  return createHash('sha256')
    .update(`${key.clientEmail}\n${key.privateKeyId}\n${key.privateKey}`)
    .digest('hex');
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/** Google's refusal as something the newsroom can act on. */
export function inspectError(
  status: number,
  body: unknown,
  property: string,
  clientEmail: string,
): SearchConsoleError {
  const error = obj(obj(body).error);
  const message = said(text(error.message, 1000) ?? '');
  const lower = message.toLowerCase();
  if (status === 429) {
    return new SearchConsoleError(
      'Google’s daily limit for inspections is reached. Checks resume later.',
      'quota',
      status,
    );
  }
  if (status >= 500) {
    return new SearchConsoleError(
      'Search Console didn’t answer. Checks try again shortly.',
      'temporary',
      status,
    );
  }
  if (
    lower.includes('has not been used in project') ||
    lower.includes('it is disabled') ||
    lower.includes('service_disabled')
  ) {
    return new SearchConsoleError(
      'Turn on the Google Search Console API in the service account’s Google Cloud project (APIs & Services › Library), wait a minute, then test again.',
      'setup',
      status,
    );
  }
  if (status === 403 && lower.includes('not part of this property')) {
    return new SearchConsoleError(
      `Google says ${property} doesn’t include this page, or ${clientEmail} can’t use it. Enter the property exactly as Search Console lists it, and add ${clientEmail} to it as a user.`,
      'setup',
      status,
    );
  }
  if (status === 403 || status === 401) {
    return new SearchConsoleError(
      `Add ${clientEmail} as a user of ${property} in Search Console (Settings › Users and permissions › Add user, permission Full), then test again.${message ? ` Google said: ${message}` : ''}`,
      'setup',
      status,
    );
  }
  if (status === 404) {
    return new SearchConsoleError(
      `Search Console has no property ${property}. Enter it exactly as Search Console lists it.`,
      'setup',
      status,
    );
  }
  return new SearchConsoleError(
    message
      ? `Google couldn’t inspect this page: ${message}`
      : `Google couldn’t inspect this page (error ${status}).`,
    'page',
    status,
  );
}
