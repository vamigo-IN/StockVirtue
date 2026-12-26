import { Injectable, Logger, Optional } from '@nestjs/common';
import { cacheJson } from '../../common/redis-cache';
import { RedisService } from '../../redis/redis.service';
import { IndexNowService } from '../public/indexnow.service';
import { SiteRevalidator } from '../public/site-revalidator';

const GENERATION_KEY = 'news:live:gen';

/// Longest a public live blog response is reused. Every change clears the
/// cache at once; this only bounds staleness if that step fails.
export const LIVE_CACHE_TTL_SECONDS = 30;
/// The website's cache tag for live blog pages, lists and the "Live now"
/// strip (web/src/app/api/revalidate/route.ts allows it).
export const LIVE_SITE_TAG = 'live';
/// Search engines hear about one live blog at most this often (IndexNow
/// asks for changed pages, not a ping per paragraph).
const ANNOUNCE_EVERY_SECONDS = 10 * 60;

/** A live blog's public address on the website. */
export const livePath = (slug: string) => `/news/live/${slug}`;

/**
 * Cache for the public live blog API, apart from the news cache: a live blog
 * changes every few minutes during market hours, and each change should not
 * throw away every cached story and listing. Keys carry their own
 * generation, so one INCR retires them all. Fail-open, like NewsCache.
 */
@Injectable()
export class LiveCache {
  private readonly logger = new Logger(LiveCache.name);

  constructor(
    private readonly redis: RedisService,
    private readonly revalidator: SiteRevalidator,
    @Optional() private readonly indexNow?: IndexNowService,
  ) {}

  async get<T>(
    key: string,
    load: () => Promise<T>,
    ttlSeconds = LIVE_CACHE_TTL_SECONDS,
  ): Promise<T> {
    let generation: string;
    try {
      generation = (await this.redis.client.get(GENERATION_KEY)) ?? '0';
    } catch {
      return load();
    }
    return cacheJson(
      this.redis.client,
      `news:live:v${generation}:${key}`,
      ttlSeconds,
      load,
    );
  }

  /**
   * Something readers can see in a live blog changed: retire the cached
   * answers and ask the website to refresh its live pages. (A change stories
   * show too, such as a story added to a live blog, also clears the news
   * cache: NewsCache.invalidate.) Never throws.
   */
  async invalidate(reason: string): Promise<void> {
    try {
      await this.redis.client.incr(GENERATION_KEY);
    } catch (err) {
      this.logger.warn(
        `Couldn't clear the live blog cache (${(err as Error).message}); it expires within ${LIVE_CACHE_TTL_SECONDS}s.`,
      );
    }
    this.revalidator.schedule(reason, [LIVE_SITE_TAG]);
  }

  /**
   * Tells search engines (IndexNow) that a public live blog changed, at most
   * once every ten minutes per blog; `force` for going live or ending, which
   * are always worth a ping. Best-effort: never throws.
   */
  async announce(blog: { id: string; slug: string }, force = false) {
    if (!this.indexNow) return;
    try {
      const fresh = await this.redis.client.set(
        `news:live:announced:${blog.id}`,
        '1',
        'EX',
        ANNOUNCE_EVERY_SECONDS,
        'NX',
      );
      if (!fresh && !force) return;
    } catch {
      // Without Redis, ping only the moments that matter.
      if (!force) return;
    }
    await this.indexNow
      .submitPaths([livePath(blog.slug)])
      .catch(() => undefined);
  }
}
