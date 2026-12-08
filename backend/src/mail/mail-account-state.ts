import { Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { istDate } from '../common/market-calendar';
import type { MailAccount, MailGroup, SmtpFailure } from './mail-accounts';

/// What the email accounts have done lately, shared by every process that
/// sends (the API and the worker) through Redis: emails sent this minute,
/// hour and day (for the limits and "least used"), the round-robin turn,
/// and which accounts are resting after their provider refused them.
///
/// Redis trouble never stops an email: each call waits at most 400 ms, and
/// while Redis is down (30 s after a failure) this process keeps its own
/// counts, so the limits hold per process until it's back.

const WAIT_MS = 400;
const DOWN_FOR_MS = 30_000;
const PREFIX = 'mail:acct:';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_KEEP_MS = 48 * HOUR_MS;
const LAST_KEEP_S = 7 * 24 * 3600;

/** Which of an account's limits stopped it. */
export type LimitHit = 'minute' | 'hour' | 'day';

/** An account's recent use, for the console. */
export interface MailAccountUse {
  sentThisMinute: number;
  sentThisHour: number;
  sentToday: number;
  failedToday: number;
  /** Until when it rests after its provider refused it (null: it doesn't). */
  restingUntil: number | null;
  restReason: string | null;
  lastFailure: { at: number; kind: string; text: string } | null;
  lastSentAt: number | null;
}

/** Checks the three windows; counts an email in each when none is full. */
const RESERVE = `
for i = 1, 3 do
  local cap = tonumber(ARGV[i])
  if cap > 0 and tonumber(redis.call('GET', KEYS[i]) or '0') >= cap then
    return i
  end
end
for i = 1, 3 do
  if redis.call('INCR', KEYS[i]) == 1 then
    redis.call('PEXPIRE', KEYS[i], ARGV[i + 3])
  end
end
return 0`;

/** Takes back an email counted by RESERVE that wasn't sent. */
const RELEASE = `
for i = 1, 3 do
  if tonumber(redis.call('GET', KEYS[i]) or '0') > 0 then
    redis.call('DECR', KEYS[i])
  end
end
return 0`;

const HITS: (LimitHit | null)[] = [null, 'minute', 'hour', 'day'];

class TimedOut extends Error {}

function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new TimedOut('Redis is slow')), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The three counter keys of an account at `now`, and how long each lives. */
function windows(id: string, now: number) {
  return {
    keys: [
      `${PREFIX}${id}:m:${Math.floor(now / MINUTE_MS)}`,
      `${PREFIX}${id}:h:${Math.floor(now / HOUR_MS)}`,
      `${PREFIX}${id}:d:${istDate(now)}`,
    ],
    ttls: [2 * MINUTE_MS, 2 * HOUR_MS, DAY_KEEP_MS],
  };
}

export class MailAccountState {
  private downUntil = 0;
  private lastWarn = 0;
  /** This process's own view, used while Redis is down. */
  private readonly local = new Map<string, { n: number; until: number }>();
  private readonly localRest = new Map<
    string,
    { until: number; reason: string }
  >();
  private localTurn = 0;

  constructor(
    private readonly redis: Redis | null,
    private readonly logger: Logger,
  ) {}

  /** Emails each account sent today, and which ones are resting. */
  async look(
    ids: string[],
    now = Date.now(),
  ): Promise<{ sentToday: Map<string, number>; resting: Set<string> }> {
    const sentToday = new Map<string, number>();
    const resting = new Set<string>();
    for (const id of ids) {
      const r = this.localRest.get(id);
      if (r && r.until > now) resting.add(id);
    }
    if (ids.length === 0) return { sentToday, resting };
    const answer = await this.ask(async (redis) => {
      const day = ids.map((id) => windows(id, now).keys[2]);
      const rest = ids.map((id) => `${PREFIX}${id}:rest`);
      return redis.mget(...day, ...rest);
    });
    if (answer) {
      ids.forEach((id, i) => {
        sentToday.set(id, Number(answer[i] ?? 0) || 0);
        if (answer[ids.length + i]) resting.add(id);
      });
    } else {
      for (const id of ids) {
        sentToday.set(id, this.localCount(windows(id, now).keys[2], now));
      }
    }
    return { sentToday, resting };
  }

  /** The next round-robin turn for a kind of email. */
  async turn(group: MailGroup): Promise<number> {
    const n = await this.ask((redis) => redis.incr(`mail:turn:${group}`));
    return n ?? ++this.localTurn;
  }

  /**
   * Counts an email against the account's limits: null when it may send,
   * else the limit that's full (nothing counted then).
   */
  async reserve(
    account: MailAccount,
    now = Date.now(),
  ): Promise<LimitHit | null> {
    const { keys, ttls } = windows(account.id, now);
    const caps = [
      account.limits.perMinute ?? 0,
      account.limits.perHour ?? 0,
      account.limits.perDay ?? 0,
    ];
    const answer = await this.ask(
      (redis) =>
        redis.eval(RESERVE, 3, ...keys, ...caps, ...ttls) as Promise<number>,
    );
    if (answer !== null) return HITS[Number(answer)] ?? null;
    for (let i = 0; i < 3; i++) {
      if (caps[i] > 0 && this.localCount(keys[i], now) >= caps[i]) {
        return HITS[i + 1];
      }
    }
    keys.forEach((k, i) => this.localAdd(k, 1, now + ttls[i]));
    return null;
  }

  /** Takes back a reserved email that wasn't sent. */
  async release(account: MailAccount, now = Date.now()): Promise<void> {
    const { keys } = windows(account.id, now);
    const done = await this.ask(
      (redis) => redis.eval(RELEASE, 3, ...keys) as Promise<number>,
    );
    if (done === null) for (const k of keys) this.localAdd(k, -1, now);
  }

  /** Notes a sent email's time (for the console). */
  async sent(account: MailAccount, now = Date.now()): Promise<void> {
    await this.ask((redis) =>
      redis.set(`${PREFIX}${account.id}:sent`, String(now), 'EX', LAST_KEEP_S),
    );
  }

  /** Notes a failed send, and rests the account when the failure says so. */
  async failed(
    account: MailAccount,
    failure: SmtpFailure,
    text: string,
    now = Date.now(),
  ): Promise<void> {
    const reason = `${failure.kind}: ${text}`.slice(0, 300);
    if (failure.restMs > 0) {
      this.localRest.set(account.id, { until: now + failure.restMs, reason });
    }
    await this.ask((redis) => {
      const day = `${PREFIX}${account.id}:f:${istDate(now)}`;
      const multi = redis
        .multi()
        .incr(day)
        .pexpire(day, DAY_KEEP_MS)
        .set(
          `${PREFIX}${account.id}:last`,
          JSON.stringify({ at: now, kind: failure.kind, text }),
          'EX',
          LAST_KEEP_S,
        );
      if (failure.restMs > 0) {
        multi.set(`${PREFIX}${account.id}:rest`, reason, 'PX', failure.restMs);
      }
      return multi.exec();
    });
  }

  /** Ends an account's rest (the admin fixed it, or it was resumed). */
  async wake(id: string): Promise<void> {
    this.localRest.delete(id);
    await this.ask((redis) => redis.del(`${PREFIX}${id}:rest`));
  }

  /** Each account's recent use, for the console. */
  async use(
    ids: string[],
    now = Date.now(),
  ): Promise<Map<string, MailAccountUse>> {
    const out = new Map<string, MailAccountUse>();
    if (ids.length === 0) return out;
    const answer = await this.ask(async (redis) => {
      const multi = redis.multi();
      for (const id of ids) {
        const { keys } = windows(id, now);
        multi
          .mget(...keys, `${PREFIX}${id}:f:${istDate(now)}`)
          .get(`${PREFIX}${id}:rest`)
          .pttl(`${PREFIX}${id}:rest`)
          .get(`${PREFIX}${id}:last`)
          .get(`${PREFIX}${id}:sent`);
      }
      return multi.exec();
    });
    ids.forEach((id, i) => {
      const local = this.localRest.get(id);
      const localRest = local && local.until > now ? local : null;
      if (!answer) {
        const { keys } = windows(id, now);
        out.set(id, {
          sentThisMinute: this.localCount(keys[0], now),
          sentThisHour: this.localCount(keys[1], now),
          sentToday: this.localCount(keys[2], now),
          failedToday: 0,
          restingUntil: localRest?.until ?? null,
          restReason: localRest?.reason ?? null,
          lastFailure: null,
          lastSentAt: null,
        });
        return;
      }
      const part = (j: number) => answer[i * 5 + j]?.[1];
      const counts = (part(0) as (string | null)[] | undefined) ?? [];
      const rest = part(1) as string | null;
      const restMs = Number(part(2));
      let last: MailAccountUse['lastFailure'] = null;
      try {
        const raw = part(3) as string | null;
        const parsed = raw
          ? (JSON.parse(raw) as {
              at?: unknown;
              kind?: unknown;
              text?: unknown;
            })
          : null;
        if (parsed && typeof parsed.at === 'number') {
          last = {
            at: parsed.at,
            kind: typeof parsed.kind === 'string' ? parsed.kind : '',
            text: typeof parsed.text === 'string' ? parsed.text : '',
          };
        }
      } catch {
        last = null;
      }
      const sentAt = Number(part(4));
      out.set(id, {
        sentThisMinute: Number(counts[0] ?? 0) || 0,
        sentThisHour: Number(counts[1] ?? 0) || 0,
        sentToday: Number(counts[2] ?? 0) || 0,
        failedToday: Number(counts[3] ?? 0) || 0,
        restingUntil:
          rest && restMs > 0 ? now + restMs : (localRest?.until ?? null),
        restReason: rest ?? localRest?.reason ?? null,
        lastFailure: last,
        lastSentAt: Number.isFinite(sentAt) && sentAt > 0 ? sentAt : null,
      });
    });
    return out;
  }

  /** Runs a Redis call, or answers null while Redis is down or slow. */
  private async ask<T>(call: (redis: Redis) => Promise<T>): Promise<T | null> {
    const now = Date.now();
    if (!this.redis || now < this.downUntil) return null;
    try {
      return await within(WAIT_MS, call(this.redis));
    } catch (err) {
      this.downUntil = Date.now() + DOWN_FOR_MS;
      if (Date.now() - this.lastWarn >= 60_000) {
        this.lastWarn = Date.now();
        this.logger.warn(
          `Email account limits are counted in this process only for now: Redis didn't answer (${(err as Error).message}).`,
        );
      }
      return null;
    }
  }

  private localCount(key: string, now: number): number {
    const c = this.local.get(key);
    return c && c.until > now ? c.n : 0;
  }

  private localAdd(key: string, by: number, until: number): void {
    const now = Date.now();
    const c = this.local.get(key);
    const n = Math.max(0, (c && c.until > now ? c.n : 0) + by);
    this.local.set(key, { n, until: Math.max(until, c?.until ?? 0) });
    if (this.local.size > 2_000) {
      for (const [k, v] of this.local) if (v.until <= now) this.local.delete(k);
    }
  }
}
