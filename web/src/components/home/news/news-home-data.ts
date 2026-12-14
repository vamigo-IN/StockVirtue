import 'server-only';
import { getAcademy } from '@/academy/api';
import type { AcademyIndex, AcademyLessonSummary } from '@/academy/types';
import { MOST_READ_POOL, notShown } from '@/components/news/MostRead';
import { playStoreUrl } from '@/lib/metadata';
import { getSettings } from '@/lib/settings';
import { getIpos, getSnapshot } from '@/market/server';
import type { IpoBoard, Snapshot } from '@/market/types';
import { getHome, getHubListing, getListing, getTrending } from '@/news/api';
import { LANDING_PAGES, newsPath, type LandingSlug } from '@/news/routes';
import type { HomeSection, NewsCard } from '@/news/types';

/** The section boxes, in order (the news site's section pages). */
const HUBS: readonly LandingSlug[] = ['markets', 'ipo', 'commodities', 'education'];

/** A section box: its stories (a picture story, then headlines). */
export interface HomeHub {
  slug: LandingSlug;
  title: string;
  href: string;
  items: NewsCard[];
}

/** Everything the news home page draws, every source null-safe. */
export interface NewsHomeData {
  breaking: NewsCard[];
  lead: NewsCard | null;
  /** Beside the lead. */
  second: NewsCard[];
  /** The newest stories not shown above: times and headlines. */
  latest: NewsCard[];
  hubs: HomeHub[];
  mostRead: NewsCard[];
  /** The newest story's time, for the dateline (never the clock: the page is cached). */
  newest: string | null;
  snapshot: Snapshot | null;
  ipos: IpoBoard | null;
  /** The first lesson of each module, then more, for the Academy band. */
  lessons: AcademyLessonSummary[];
  lessonCount: number;
  playUrl: string;
}

/** A source that failed is empty: the home page never fails for one box. */
async function safe<T>(p: Promise<T>, empty: T): Promise<T> {
  try {
    return await p;
  } catch (err) {
    console.warn(`News home: a source failed (${(err as Error).message}); its box is left out.`);
    return empty;
  }
}

/**
 * Picks the stories in reading order, so none shows twice on the page:
 * the editors' top stories first (featured, then latest, then their
 * section picks), then the newest stories, then each section's.
 */
function picker() {
  const shown = new Set<string>();
  return {
    shown,
    take(pool: readonly NewsCard[], count: number, want?: (c: NewsCard) => boolean): NewsCard[] {
      const out: NewsCard[] = [];
      for (const card of pool) {
        if (out.length >= count) break;
        if (shown.has(card.id) || (want && !want(card))) continue;
        shown.add(card.id);
        out.push(card);
      }
      return out;
    },
  };
}

/** The editors' order of the CMS front: featured, then latest, then the rest. */
function topPool(sections: readonly HomeSection[]): NewsCard[] {
  const rank = (s: HomeSection) => (s.type === 'featured' ? 0 : s.type === 'latest' ? 1 : 2);
  return [...sections]
    .filter((s) => s.type !== 'breaking' && s.type !== 'trending' && s.type !== 'app_promo')
    .sort((a, b) => rank(a) - rank(b))
    .flatMap((s) => s.items);
}

/** First lessons of each module (a taste of every subject), then the rest in order. */
function lessonPicks(academy: AcademyIndex, count: number): AcademyLessonSummary[] {
  const firsts = academy.modules.map((m) => m.lessons[0]).filter(Boolean);
  const rest = academy.modules.flatMap((m) => m.lessons.slice(1));
  // Lessons with charts lead: they show best what the Academy is.
  const charted = [...firsts, ...rest].sort((a, b) => Number(b.charts > 0) - Number(a.charts > 0));
  return charted.slice(0, count);
}

export async function loadNewsHome(): Promise<NewsHomeData> {
  const [home, latestPage, trending, academy, snapshot, ipos, settings, ...hubPages] = await Promise.all([
    safe(getHome(), { sections: [] as HomeSection[] }),
    safe(getListing({ limit: 24 }), null),
    getTrending(MOST_READ_POOL),
    getAcademy(),
    safe(getSnapshot(), null),
    safe(getIpos(), null),
    getSettings(),
    ...HUBS.map((hub) => safe(getHubListing(hub, { limit: 8 }), null)),
  ]);

  const breaking = home.sections.find((s) => s.type === 'breaking')?.items.slice(0, 3) ?? [];
  const latestItems = latestPage?.items ?? [];
  const pool = [...topPool(home.sections), ...latestItems];
  const pick = picker();
  // A lead with a picture where there is one: the page opens on it.
  const lead: NewsCard | null =
    pick.take(pool, 1, (c) => !!c.image)[0] ?? pick.take(pool, 1)[0] ?? null;
  const second = pick.take(pool, 2, (c) => !!c.image);
  if (second.length < 2) second.push(...pick.take(pool, 2 - second.length));
  const latest = pick.take(latestItems, 8);

  const hubs: HomeHub[] = [];
  HUBS.forEach((slug, i) => {
    const items = pick.take(hubPages[i]?.items ?? [], 4);
    // A box with a single story looks broken; it waits for a second.
    if (items.length >= 2) {
      hubs.push({ slug, title: LANDING_PAGES[slug].title, href: newsPath.hub(slug), items });
    }
  });

  const all = [lead, ...second, ...latest, ...hubs.flatMap((h) => h.items)].filter(
    (c): c is NewsCard => !!c,
  );
  const newest = all.reduce<string | null>(
    (best, c) => (!best || Date.parse(c.publishedAt) > Date.parse(best) ? c.publishedAt : best),
    null,
  );

  return {
    breaking,
    lead,
    second,
    latest,
    hubs,
    mostRead: notShown(trending, all, 5),
    newest,
    snapshot,
    ipos,
    lessons: lessonPicks(academy, 6),
    lessonCount: academy.modules.reduce((n, m) => n + m.lessons.length, 0),
    playUrl: playStoreUrl(settings),
  };
}
