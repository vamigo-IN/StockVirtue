import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NewsIndexStatus, NewsStatus, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { SecretBoxService, SecretUnreadableError } from '../common/secret-box';
import { AppConfig } from '../config/configuration';
import {
  listedWhere,
  MIN_INDEXABLE_WORDS,
} from '../newsroom/public/public-articles';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import {
  GoogleSearchConsole,
  Inspection,
  SearchConsoleError,
} from './google-search-console';
import {
  emptySetup,
  FIRST_CHECK_AFTER_MS,
  GOOGLE_DAILY_QUOTA,
  nextCheckAfter,
  normaliseProperty,
  NOT_OFFERED,
  perSweep,
  PROBLEM_RETRY_MS,
  propertyCovers,
  QUOTA_PAUSE_MS,
  quotaDay,
  readKeyFile,
  readSetup,
  readStatus,
  retryAfter,
  SEARCH_CONSOLE_KEY,
  SEARCH_CONSOLE_STATUS_KEY,
  SearchConsoleSetup,
  SearchConsoleStatus,
  ServiceAccountKey,
  UNCHECKED_WHERE,
} from './search-console-config';
import { SearchConsoleSetupDto } from './search-console.dto';

const DAY = 86_400_000;
const CONFLICT =
  'Someone else changed the Search Console setup while you were editing. Reload the page and make your changes again.';

export interface SearchConsoleView {
  version: number;
  updatedAt: Date | null;
  property: string;
  /** The service account to add as a user of the property. */
  clientEmail: string;
  hasKey: boolean;
  /** The saved key can't be opened (the encryption key changed): paste it again. */
  keyProblem: string | null;
  enabled: boolean;
  dailyLimit: number;
  /** A property and a readable key: stories can be checked. */
  ready: boolean;
  status: SearchConsoleStatus;
  /** Inspections used in Google's current day (it resets at midnight Pacific time). */
  usedToday: number;
  googleQuota: number;
  /** Published stories long enough to index, by what Google said. */
  stories: { indexed: number; notIndexed: number; unchecked: number };
  siteUrl: string;
}

export type IndexStatusView = Omit<
  NewsIndexStatus,
  'articleId' | 'createdAt' | 'updatedAt'
>;

export interface ArticleGoogleView {
  /** Search Console is set up (a property and a key). */
  ready: boolean;
  /** Published and public: Google can be asked about it. */
  published: boolean;
  url: string;
  status: IndexStatusView | null;
}

type Story = {
  id: string;
  slug: string;
  publishedAt: Date | null;
  seo: Prisma.JsonValue;
};

interface Ready {
  setup: SearchConsoleSetup;
  key: ServiceAccountKey;
}

/**
 * Whether Google has indexed the published stories, from Search Console's
 * URL Inspection API: the setup (seo.update), a test, "Check now" on a
 * story, and the worker's sweep, which spreads the day's limit over the day.
 */
@Injectable()
export class SearchConsoleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly google: GoogleSearchConsole,
  ) {}

  /** The public website's address, without a trailing slash. */
  siteUrl(): string {
    return this.config
      .get('site', { infer: true })
      .publicUrl.replace(/\/+$/, '');
  }

  /** A story's address on the website, as the sitemap lists it. */
  storyUrl(slug: string): string {
    return `${this.siteUrl()}/news/${encodeURIComponent(slug)}`;
  }

  async current(): Promise<{
    setup: SearchConsoleSetup;
    version: number;
    updatedAt: Date | null;
  }> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: SEARCH_CONSOLE_KEY },
    });
    return row
      ? {
          setup: readSetup(row.value),
          version: row.version,
          updatedAt: row.updatedAt,
        }
      : { setup: emptySetup(), version: 0, updatedAt: null };
  }

  async status(): Promise<SearchConsoleStatus> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: SEARCH_CONSOLE_STATUS_KEY },
    });
    return readStatus(row?.value);
  }

  async view(now = new Date()): Promise<SearchConsoleView> {
    const { setup, version, updatedAt } = await this.current();
    const keyProblem = setup.privateKey ? this.keyProblem(setup) : null;
    const eligible = this.eligibleWhere(now);
    const [status, usedToday, indexed, notIndexed, unchecked] =
      await Promise.all([
        this.status(),
        this.usedToday(now),
        this.prisma.newsIndexStatus.count({
          where: { indexed: true, article: eligible },
        }),
        this.prisma.newsIndexStatus.count({
          where: { indexed: false, article: eligible },
        }),
        this.prisma.newsArticle.count({
          where: { AND: [eligible, UNCHECKED_WHERE] },
        }),
      ]);
    return {
      version,
      updatedAt,
      property: setup.property,
      clientEmail: setup.clientEmail,
      hasKey: !!setup.privateKey,
      keyProblem,
      enabled: setup.enabled,
      dailyLimit: setup.dailyLimit,
      ready: !!setup.property && !!setup.privateKey && !keyProblem,
      status,
      usedToday,
      googleQuota: GOOGLE_DAILY_QUOTA,
      stories: { indexed, notIndexed, unchecked },
      siteUrl: this.siteUrl(),
    };
  }

  async save(
    actor: StaffPrincipal,
    dto: SearchConsoleSetupDto,
    client: ClientInfo,
  ): Promise<SearchConsoleView> {
    const { setup: before, version } = await this.current();
    if (dto.version !== version) throw new ConflictException(CONFLICT);
    const next: SearchConsoleSetup = { ...before };
    if (dto.property !== undefined) {
      const property = normaliseProperty(dto.property);
      if (property === null) {
        throw new BadRequestException(
          'Enter the property as Search Console lists it: sc-domain:stockvirtue.com for a Domain property, or https://stockvirtue.com/ for a URL prefix.',
        );
      }
      next.property = property;
    }
    const pasted = dto.key?.trim();
    if (pasted) {
      const read = readKeyFile(pasted);
      if ('problem' in read) throw new BadRequestException(read.problem);
      next.clientEmail = read.key.clientEmail;
      next.privateKeyId = read.key.privateKeyId;
      next.privateKey = this.secrets.seal(
        read.key.privateKey,
        'search-console',
      );
    } else if (dto.removeKey) {
      next.clientEmail = '';
      next.privateKey = '';
      next.privateKeyId = '';
    }
    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.dailyLimit !== undefined) next.dailyLimit = dto.dailyLimit;
    if (next.enabled && (!next.property || !next.privateKey)) {
      throw new BadRequestException(
        'Enter the property and paste the key before switching on automatic checks.',
      );
    }

    const value = next as unknown as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      if (version === 0) {
        try {
          await tx.siteConfig.create({
            data: {
              key: SEARCH_CONSOLE_KEY,
              value,
              version: 1,
              updatedById: actor.staffId,
            },
          });
        } catch (err) {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            throw new ConflictException(CONFLICT);
          }
          throw err;
        }
      } else {
        const res = await tx.siteConfig.updateMany({
          where: { key: SEARCH_CONSOLE_KEY, version },
          data: {
            value,
            version: { increment: 1 },
            updatedById: actor.staffId,
          },
        });
        if (res.count === 0) throw new ConflictException(CONFLICT);
      }
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'search_console.setup.update',
          entityType: 'SiteConfig',
          entityId: SEARCH_CONSOLE_KEY,
          before: auditable(before),
          after: auditable(next),
          meta: { newKey: !!pasted },
          ...client,
        },
        tx,
      );
    });
    if (pasted || dto.removeKey) this.google.forget();
    // A save is a fix: the sweep tries again at once.
    await this.writeStatus({
      problem: null,
      problemAt: null,
      pausedUntil: null,
    });
    return this.view();
  }

  /** Asks Google about the home page: proves the key, the API and the property. */
  async test(now = new Date()) {
    const ready = await this.ready();
    const url = `${this.siteUrl()}/`;
    const outside = this.outsideProperty(ready.setup.property, url);
    if (outside) throw new BadRequestException(outside);
    await this.take(GOOGLE_DAILY_QUOTA, now);
    try {
      const r = await this.google.inspect(ready.key, ready.setup.property, url);
      await this.writeStatus({
        problem: null,
        problemAt: null,
        pausedUntil: null,
        lastOkAt: now.toISOString(),
      });
      return {
        url,
        indexed: r.indexed,
        coverageState: r.coverageState,
        link: r.link,
      };
    } catch (err) {
      throw await this.refusal(err, now);
    }
  }

  /** "Check now": asks Google about one story at once. */
  async checkArticle(id: string, now = new Date()): Promise<ArticleGoogleView> {
    const story = await this.prisma.newsArticle.findUnique({
      where: { id },
      select: {
        id: true,
        slug: true,
        status: true,
        publishedAt: true,
        seo: true,
        indexStatus: { select: { failures: true } },
      },
    });
    if (!story) throw new NotFoundException('Story not found.');
    if (!isPublic(story, now)) {
      throw new BadRequestException(
        'Only published stories can be checked on Google.',
      );
    }
    const ready = await this.ready();
    await this.take(GOOGLE_DAILY_QUOTA, now);
    try {
      await this.inspectStory(
        ready,
        story,
        story.indexStatus?.failures ?? 0,
        now,
      );
      await this.writeStatus({ lastOkAt: now.toISOString() });
    } catch (err) {
      throw await this.refusal(err, now);
    }
    return this.articleView(id, now);
  }

  async articleView(id: string, now = new Date()): Promise<ArticleGoogleView> {
    const story = await this.prisma.newsArticle.findUnique({
      where: { id },
      select: {
        slug: true,
        status: true,
        publishedAt: true,
        indexStatus: true,
      },
    });
    if (!story) throw new NotFoundException('Story not found.');
    const { setup } = await this.current();
    return {
      ready: !!setup.property && !!setup.privateKey,
      published: isPublic(story, now),
      url: this.storyUrl(story.slug),
      status: story.indexStatus ? statusView(story.indexStatus) : null,
    };
  }

  /**
   * The worker's sweep (every 10 minutes): stories never checked (newest
   * first) and those due again, up to the day's limit spread over the day.
   * A setup problem pauses it for PROBLEM_RETRY_MS (a save or a good test
   * resumes it at once); Google's limit, for QUOTA_PAUSE_MS.
   */
  async sweep(now = new Date()): Promise<{
    checked: number;
    indexed: number;
    failed: number;
    skipped?: 'off' | 'problem' | 'paused' | 'limit';
  }> {
    const done = { checked: 0, indexed: 0, failed: 0 };
    const { setup } = await this.current();
    if (!setup.enabled || !setup.property || !setup.privateKey) {
      return { ...done, skipped: 'off' };
    }
    const status = await this.status();
    if (
      status.problem &&
      status.problemAt &&
      now.getTime() - Date.parse(status.problemAt) < PROBLEM_RETRY_MS
    ) {
      return { ...done, skipped: 'problem' };
    }
    if (status.pausedUntil && Date.parse(status.pausedUntil) > now.getTime()) {
      return { ...done, skipped: 'paused' };
    }
    let ready: Ready;
    try {
      ready = await this.ready();
    } catch (err) {
      if (!(err instanceof BadRequestException)) throw err;
      await this.writeStatus({
        problem: err.message,
        problemAt: now.toISOString(),
      });
      return { ...done, skipped: 'problem' };
    }
    const stories = await this.due(now, perSweep(setup.dailyLimit));
    for (const s of stories) {
      if (!(await this.take(setup.dailyLimit, now, false))) {
        return { ...done, skipped: 'limit' };
      }
      try {
        const r = await this.inspectStory(ready, s.story, s.failures, now);
        done.checked++;
        if (r.indexed) done.indexed++;
      } catch (err) {
        if (!(err instanceof SearchConsoleError)) throw err;
        if (err.kind === 'page') {
          done.failed++;
          continue;
        }
        if (err.kind === 'setup') {
          await this.writeStatus({
            problem: err.message,
            problemAt: now.toISOString(),
          });
        } else if (err.kind === 'quota') {
          await this.writeStatus({
            pausedUntil: new Date(now.getTime() + QUOTA_PAUSE_MS).toISOString(),
          });
        }
        // 'temporary': the next sweep tries again.
        break;
      }
    }
    if (done.checked) {
      await this.writeStatus({
        problem: null,
        problemAt: null,
        pausedUntil: null,
        lastOkAt: now.toISOString(),
      });
    }
    return done;
  }

  // ── Inside ─────────────────────────────────────────────────────────────

  /** Published stories long enough to offer search engines (as the sitemap). */
  private eligibleWhere(now: Date): Prisma.NewsArticleWhereInput {
    return {
      AND: [listedWhere(now), { wordCount: { gte: MIN_INDEXABLE_WORDS } }],
    };
  }

  /**
   * The next stories to check: half the batch from those due again (oldest
   * due first), the rest from those never checked (newest first), either
   * side filling what the other leaves. Stories that ask search engines not
   * to index them, or name another page as the original, are set aside for
   * a week instead.
   */
  private async due(
    now: Date,
    count: number,
  ): Promise<{ story: Story; failures: number }[]> {
    const eligible: Prisma.NewsArticleWhereInput = {
      AND: [
        this.eligibleWhere(now),
        {
          publishedAt: { lte: new Date(now.getTime() - FIRST_CHECK_AFTER_MS) },
        },
      ],
    };
    const storySelect = {
      id: true,
      slug: true,
      publishedAt: true,
      seo: true,
    } as const;
    const [again, fresh] = await Promise.all([
      this.prisma.newsIndexStatus.findMany({
        where: { nextCheckAt: { lte: now }, article: eligible },
        orderBy: { nextCheckAt: 'asc' },
        take: count * 2,
        select: { failures: true, article: { select: storySelect } },
      }),
      this.prisma.newsArticle.findMany({
        where: { AND: [eligible, { indexStatus: { is: null } }] },
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        take: count * 2,
        select: storySelect,
      }),
    ]);
    const offered = async (story: Story) => {
      if (offeredToSearch(story)) return true;
      await this.prisma.newsIndexStatus.upsert({
        where: { articleId: story.id },
        create: {
          articleId: story.id,
          url: this.storyUrl(story.slug),
          verdict: NOT_OFFERED,
          nextCheckAt: new Date(now.getTime() + 7 * DAY),
        },
        update: { nextCheckAt: new Date(now.getTime() + 7 * DAY) },
      });
      return false;
    };
    const dueAgain: { story: Story; failures: number }[] = [];
    for (const r of again) {
      if (await offered(r.article)) {
        dueAgain.push({ story: r.article, failures: r.failures });
      }
    }
    const neverChecked: { story: Story; failures: number }[] = [];
    for (const story of fresh) {
      if (await offered(story)) neverChecked.push({ story, failures: 0 });
    }
    const half = Math.ceil(count / 2);
    const first = dueAgain.slice(0, half);
    const second = neverChecked.slice(0, count - first.length);
    const rest = dueAgain.slice(
      half,
      half + count - first.length - second.length,
    );
    return [...first, ...second, ...rest];
  }

  /** Asks Google about one story and keeps the answer (or why it failed). */
  private async inspectStory(
    ready: Ready,
    story: Story,
    failures: number,
    now: Date,
  ): Promise<Inspection> {
    const url = this.storyUrl(story.slug);
    const outside = this.outsideProperty(ready.setup.property, url);
    if (outside) throw new SearchConsoleError(outside, 'setup');
    let r: Inspection;
    try {
      r = await this.google.inspect(ready.key, ready.setup.property, url);
    } catch (err) {
      if (err instanceof SearchConsoleError && err.kind === 'page') {
        const failed = failures + 1;
        await this.prisma.newsIndexStatus.upsert({
          where: { articleId: story.id },
          create: {
            articleId: story.id,
            url,
            error: err.message,
            failures: failed,
            checkedAt: now,
            nextCheckAt: retryAfter(failed, now),
          },
          update: {
            url,
            error: err.message,
            failures: failed,
            checkedAt: now,
            nextCheckAt: retryAfter(failed, now),
          },
        });
      }
      throw err;
    }
    const data = {
      url,
      indexed: r.indexed,
      verdict: r.verdict,
      coverageState: r.coverageState,
      indexingState: r.indexingState,
      pageFetchState: r.pageFetchState,
      robotsTxtState: r.robotsTxtState,
      googleCanonical: r.googleCanonical,
      lastCrawlAt: r.lastCrawlAt,
      inspectionLink: r.link,
      error: null,
      failures: 0,
      checkedAt: now,
      nextCheckAt: nextCheckAfter(r.indexed, story.publishedAt ?? now, now),
    };
    await this.prisma.newsIndexStatus.upsert({
      where: { articleId: story.id },
      create: { articleId: story.id, ...data },
      update: data,
    });
    return r;
  }

  /** The setup with its key opened, or a 400 saying what's missing. */
  private async ready(): Promise<Ready> {
    const { setup } = await this.current();
    if (!setup.property || !setup.privateKey) {
      throw new BadRequestException(
        'Set up Search Console first: Site settings › Search Console.',
      );
    }
    try {
      return {
        setup,
        key: {
          clientEmail: setup.clientEmail,
          privateKeyId: setup.privateKeyId,
          privateKey: this.secrets.open(setup.privateKey, 'search-console'),
        },
      };
    } catch (err) {
      if (err instanceof SecretUnreadableError) {
        throw new BadRequestException(
          'The saved service account key can’t be read: paste it again under Site settings › Search Console.',
        );
      }
      throw err;
    }
  }

  /** Why Google would refuse this page for the property, or null. */
  private outsideProperty(property: string, url: string): string | null {
    if (propertyCovers(property, url)) return null;
    const host = new URL(url).hostname.replace(/^www\./, '');
    return `The property ${property} doesn’t include the website’s pages (${this.siteUrl()}/…). Enter this site’s property, e.g. sc-domain:${host}.`;
  }

  private keyProblem(setup: SearchConsoleSetup): string | null {
    try {
      this.secrets.open(setup.privateKey, 'search-console');
      return null;
    } catch (err) {
      if (err instanceof SecretUnreadableError) {
        return 'The saved key can’t be read (the server’s encryption key changed). Paste the JSON key again.';
      }
      throw err;
    }
  }

  /** Google's refusal as an HTTP error, after noting what it means for the sweep. */
  private async refusal(err: unknown, now: Date): Promise<unknown> {
    if (!(err instanceof SearchConsoleError)) return err;
    if (err.kind === 'setup') {
      await this.writeStatus({
        problem: err.message,
        problemAt: now.toISOString(),
      });
      return new BadRequestException(err.message);
    }
    if (err.kind === 'quota') {
      await this.writeStatus({
        pausedUntil: new Date(now.getTime() + QUOTA_PAUSE_MS).toISOString(),
      });
      return new HttpException(err.message, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (err.kind === 'temporary') {
      return new ServiceUnavailableException(err.message);
    }
    return new BadRequestException(err.message);
  }

  private quotaKey(now: Date): string {
    return `sc:inspections:${quotaDay(now)}`;
  }

  async usedToday(now = new Date()): Promise<number> {
    const n = Number(await this.redis.client.get(this.quotaKey(now)));
    return Number.isFinite(n) ? n : 0;
  }

  /**
   * Counts one inspection against today's count; false (or a 429 when
   * `refuse`) once `limit` is used up.
   */
  private async take(
    limit: number,
    now: Date,
    refuse = true,
  ): Promise<boolean> {
    const key = this.quotaKey(now);
    const used = await this.redis.client.incr(key);
    if (used === 1) await this.redis.client.expire(key, 2 * 86_400);
    if (used <= limit) return true;
    await this.redis.client.decr(key);
    if (!refuse) return false;
    throw new HttpException(
      `Google’s limit of ${GOOGLE_DAILY_QUOTA} inspections a day is used up. Try again after midnight Pacific time (13:30 IST).`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async writeStatus(
    patch: Partial<SearchConsoleStatus>,
  ): Promise<void> {
    const next = { ...(await this.status()), ...patch };
    const value = next as unknown as Prisma.InputJsonValue;
    await this.prisma.siteConfig.upsert({
      where: { key: SEARCH_CONSOLE_STATUS_KEY },
      create: { key: SEARCH_CONSOLE_STATUS_KEY, value },
      update: { value, version: { increment: 1 } },
    });
  }
}

function isPublic(
  story: { status: NewsStatus; publishedAt: Date | null },
  now: Date,
): boolean {
  return (
    story.status === NewsStatus.PUBLISHED &&
    !!story.publishedAt &&
    story.publishedAt.getTime() <= now.getTime()
  );
}

/** As the sitemap: not marked noindex, and not naming another page as the original. */
export function offeredToSearch(story: {
  slug: string;
  seo: Prisma.JsonValue;
}) {
  const seo =
    story.seo && typeof story.seo === 'object' && !Array.isArray(story.seo)
      ? (story.seo as Record<string, unknown>)
      : {};
  if (seo.noIndex === true) return false;
  const canonical =
    typeof seo.canonicalUrl === 'string' ? seo.canonicalUrl.trim() : '';
  return !canonical || canonical.endsWith(`/news/${story.slug}`);
}

function statusView(row: NewsIndexStatus): IndexStatusView {
  return {
    url: row.url,
    indexed: row.indexed,
    verdict: row.verdict,
    coverageState: row.coverageState,
    indexingState: row.indexingState,
    pageFetchState: row.pageFetchState,
    robotsTxtState: row.robotsTxtState,
    googleCanonical: row.googleCanonical,
    lastCrawlAt: row.lastCrawlAt,
    inspectionLink: row.inspectionLink,
    error: row.error,
    failures: row.failures,
    checkedAt: row.checkedAt,
    nextCheckAt: row.nextCheckAt,
  };
}

/** The setup without its key, for the audit log. */
function auditable(s: SearchConsoleSetup) {
  return {
    property: s.property,
    clientEmail: s.clientEmail,
    key: !!s.privateKey,
    enabled: s.enabled,
    dailyLimit: s.dailyLimit,
  };
}
