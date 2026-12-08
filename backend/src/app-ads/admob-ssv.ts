import { Injectable, Logger } from '@nestjs/common';
import { KeyObject, createPublicKey, verify } from 'node:crypto';

/**
 * AdMob rewarded-ad server-side verification (SSV). When someone finishes a
 * rewarded ad, AdMob calls our callback URL (set on the ad unit in AdMob)
 * with the reward's details and an ECDSA (SHA-256, DER) signature:
 *
 *   ?ad_network=…&ad_unit=…&custom_data=…&reward_amount=…&reward_item=…
 *    &timestamp=…&transaction_id=…&user_id=…&signature=…&key_id=…
 *
 * `signature` and `key_id` are always the last two parameters; what they
 * sign is everything before "&signature=", untouched. The public keys come
 * from AdMob's key server, cached for at most a day (Google's rule).
 * https://developers.google.com/admob/android/ssv
 */
export const ADMOB_KEYS_URL =
  'https://www.gstatic.com/admob/reward/verifier-keys.json';

/** Google: verifier keys should not be cached for longer than 24 hours. */
const KEYS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** At most one fetch a minute, however many callbacks name an unknown key. */
const REFETCH_GAP_MS = 60_000;

export interface SignedQuery {
  /** The signed part: the query string before "&signature=". */
  message: string;
  signature: string;
  keyId: string;
}

/** Splits a callback's raw query string into what was signed and the signature. */
export function splitSignedQuery(rawQuery: string): SignedQuery | null {
  const at = rawQuery.lastIndexOf('&signature=');
  if (at <= 0) return null;
  const tail = new URLSearchParams(rawQuery.slice(at + 1));
  const signature = tail.get('signature');
  const keyId = tail.get('key_id');
  if (!signature || !keyId) return null;
  return { message: rawQuery.slice(0, at), signature, keyId };
}

/**
 * Checks the signature. Google's reference verifier signs the query as Java's
 * URI.getQuery() returns it (percent escapes decoded), while the bytes on the
 * wire are encoded; the two only differ when a value has escapes, so both
 * forms are tried. Either way the signature must be AdMob's.
 */
export function ssvSignatureValid(
  message: string,
  signature: string,
  key: KeyObject,
): boolean {
  const sig = Buffer.from(signature, 'base64url');
  if (sig.length === 0) return false;
  const forms = [message];
  try {
    const decoded = decodeURIComponent(message);
    if (decoded !== message) forms.push(decoded);
  } catch {
    // A malformed escape: only the raw form can match.
  }
  return forms.some((form) => {
    try {
      return verify(
        'sha256',
        Buffer.from(form, 'utf8'),
        { key, dsaEncoding: 'der' },
        sig,
      );
    } catch {
      return false;
    }
  });
}

export interface SsvReward {
  adNetwork: string | null;
  adUnit: string | null;
  /** What the app set as custom data: our ticket id. */
  customData: string | null;
  rewardAmount: number | null;
  rewardItem: string | null;
  timestamp: number | null;
  transactionId: string | null;
  /** What the app set as the user id: our user id. */
  userId: string | null;
}

export function readSsvParams(rawQuery: string): SsvReward {
  const p = new URLSearchParams(rawQuery);
  const num = (k: string) => {
    const v = p.get(k);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    adNetwork: p.get('ad_network'),
    adUnit: p.get('ad_unit'),
    customData: p.get('custom_data'),
    rewardAmount: num('reward_amount'),
    rewardItem: p.get('reward_item'),
    timestamp: num('timestamp'),
    transactionId: p.get('transaction_id'),
    userId: p.get('user_id'),
  };
}

/** The key server's reply: { keys: [{ keyId, pem, base64 }] }. */
export function parseVerifierKeys(body: unknown): Map<string, KeyObject> {
  const out = new Map<string, KeyObject>();
  const list = (body as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(list)) return out;
  for (const entry of list as unknown[]) {
    const k = entry as { keyId?: unknown; pem?: unknown; base64?: unknown };
    if (typeof k.keyId !== 'number' && typeof k.keyId !== 'string') continue;
    try {
      const key =
        typeof k.pem === 'string'
          ? createPublicKey(k.pem)
          : typeof k.base64 === 'string'
            ? createPublicKey({
                key: Buffer.from(k.base64, 'base64'),
                format: 'der',
                type: 'spki',
              })
            : null;
      if (key) out.set(String(k.keyId), key);
    } catch {
      // Skip a key that doesn't parse; the others still work.
    }
  }
  return out;
}

/** AdMob's public verifier keys, fetched on demand and cached. */
@Injectable()
export class AdmobKeysService {
  private readonly logger = new Logger(AdmobKeysService.name);
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private lastTry = 0;
  private loading: Promise<void> | null = null;

  /** Fetches the key server's JSON. Replaced in tests. */
  fetchKeys: () => Promise<unknown> = async () => {
    const res = await fetch(ADMOB_KEYS_URL, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`key server answered ${res.status}`);
    return res.json();
  };

  /** The key for [keyId], or null when AdMob's key server doesn't list it. */
  async key(keyId: string): Promise<KeyObject | null> {
    const now = Date.now();
    const old = now - this.fetchedAt > KEYS_MAX_AGE_MS;
    const missing = !this.keys.has(keyId);
    // Callbacks that arrive during a fetch wait for it rather than miss.
    const due = this.loading !== null || now - this.lastTry >= REFETCH_GAP_MS;
    if ((old || missing) && due) {
      this.loading ??= this.load().finally(() => (this.loading = null));
      await this.loading;
    }
    return this.keys.get(keyId) ?? null;
  }

  private async load(): Promise<void> {
    this.lastTry = Date.now();
    try {
      const next = parseVerifierKeys(await this.fetchKeys());
      if (next.size === 0) throw new Error('no keys in the reply');
      this.keys = next;
      this.fetchedAt = Date.now();
    } catch (err) {
      // Keep the keys we have: an hour-old key still checks a real callback.
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`AdMob verifier keys not refreshed: ${msg}`);
    }
  }
}
