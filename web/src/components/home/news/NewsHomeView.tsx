import 'server-only';
import Link from 'next/link';
import { academyPath } from '@/academy/routes';
import { AdSlot } from '@/components/ads/AdSlot';
import { LessonTile } from '@/components/academy/LessonTile';
import { CommodityBoard } from '@/components/market/CommodityBoard';
import { IpoWatch } from '@/components/market/IpoBoard';
import { MarketStatus } from '@/components/market/MarketStatus';
import { MoversBoard } from '@/components/market/MoversBoard';
import { BreakingBar, EmptyState } from '@/components/news/blocks';
import { HouseAd } from '@/components/news/HouseAd';
import { MostRead } from '@/components/news/MostRead';
import { StoryCard } from '@/components/news/StoryCard';
import { MarketsNow } from '@/components/news/front/BandModule';
import { Container } from '@/components/public/Container';
import { RuleHead } from '@/components/public/Heads';
import { clockTime, dayHeading } from '@/news/format';
import { newsPath } from '@/news/routes';
import type { NewsCard } from '@/news/types';
import type { NewsHomeData } from './news-home-data';
import s from './news-home.module.css';

/** The page's H1: what the site is, for readers and search engines. */
const H1 = 'StockVirtue: Indian stock market news, live markets and trading lessons';

/** "9:12 am" for today's stories, "13 Dec" for older ones (India time). */
const SHORT_DAY = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
});
function stamp(iso: string, newest: string | null): string {
  const day = (d: string) => SHORT_DAY.format(new Date(d));
  return newest && day(iso) === day(newest) ? clockTime(iso) : day(iso);
}

/** The dateline band: the date of the newest story and the markets' state. */
function Dateline({ newest }: { newest: string | null }) {
  return (
    <div className={s.dateline}>
      <Container className={s.datelineRow}>
        <h1 className="sr-only">{H1}</h1>
        {newest ? (
          <p className={s.dateText}>
            <time dateTime={newest}>
              {dayHeading(newest)}
              <span className={s.dateUpdated}> · Updated {clockTime(newest)} IST</span>
            </time>
          </p>
        ) : (
          <p className={s.dateText}>Indian stock market news</p>
        )}
        <MarketStatus variant="line" className={s.datelineStatus} />
      </Container>
    </div>
  );
}

/** The newest stories: a time and a headline each (one link per row). */
function LatestList({ items, newest }: { items: NewsCard[]; newest: string | null }) {
  if (!items.length) return null;
  return (
    <section aria-labelledby="home-latest" className={s.latest}>
      <div className={s.latestHead}>
        <h2 id="home-latest" className={s.boxTitle}>
          Latest news
        </h2>
        <Link href={newsPath.latest()} className={s.quiet}>
          All
        </Link>
      </div>
      <ol className={s.latestList}>
        {items.map((c) => (
          <li key={c.id} className={s.latestItem}>
            <time dateTime={c.publishedAt} className={s.latestTime}>
              {stamp(c.publishedAt, newest)}
            </time>
            <Link href={newsPath.article(c.slug)} className={s.latestLink}>
              {c.title}
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The news home page (owner, 14 Dec 2026): stockvirtue.com/ as a news
 * front, while Settings › Advertising › Home page says so; the app's
 * showcase page (HomeView) otherwise. It takes ads like the news pages
 * (AdSense, and the four home-* places under Ads). SERVER component; the
 * market boards are client components with the server's numbers.
 *
 * Top to bottom: breaking news, the top banner, the dateline, the top
 * stories (a lead, two more and the latest headlines), a banner, the
 * markets, the section boxes beside a rail (an ad, most read, IPOs), a
 * banner, the Academy's lessons and the app. No story shows twice
 * (news-home-data.ts picks them in this order).
 */
export function NewsHomeView({ data }: { data: NewsHomeData }) {
  const { lead, second, latest, hubs, newest } = data;
  return (
    <div className={s.page}>
      {data.breaking.length ? <BreakingBar items={data.breaking} className={s.breaking} /> : null}
      <Container>
        <AdSlot id="home-top" />
      </Container>
      <Dateline newest={newest} />

      {lead ? (
        <Container as="section" aria-label="Top stories" className={s.top}>
          <div className={s.lead}>
            <StoryCard card={lead} variant="splash" priority headingLevel="h2" />
          </div>
          {second.length ? (
            <div className={s.second}>
              {second.map((c) => (
                <StoryCard key={c.id} card={c} variant="feature" headingLevel="h2" />
              ))}
            </div>
          ) : null}
          <LatestList items={latest} newest={newest} />
        </Container>
      ) : (
        <Container className={s.band}>
          <EmptyState title="The newsroom is getting ready">
            The first stories appear here as soon as they are published.
          </EmptyState>
        </Container>
      )}

      <Container>
        <AdSlot id="home-middle" />
      </Container>

      <Container as="section" aria-labelledby="section-home-markets" className={`${s.band} ${s.marketsBand}`}>
        <RuleHead id="home-markets" title="Markets today" href="/news/markets" linkLabel="Markets news" />
        <div className={s.markets}>
          <aside aria-labelledby="home-markets-now" className={s.module}>
            <MarketsNow snapshot={data.snapshot} headingId="home-markets-now" />
          </aside>
          <aside aria-label="Biggest moves" className={s.module}>
            <MoversBoard variant="rail" />
          </aside>
          <aside aria-labelledby="home-commodities" className={s.module}>
            <CommodityBoard
              initial={data.snapshot}
              density="rail"
              maxCommodities={4}
              maxCurrencies={2}
              titleId="home-commodities"
            />
          </aside>
        </div>
      </Container>

      <Container className={s.split}>
        <div className={s.hubs}>
          {hubs.map((hub, i) => (
            <section
              key={hub.slug}
              aria-labelledby={`section-home-${hub.slug}`}
              // An odd last box takes the whole row, not half of it beside a gap.
              className={hubs.length % 2 === 1 && i === hubs.length - 1 ? `${s.hub} ${s.hubWide}` : s.hub}
            >
              <RuleHead id={`home-${hub.slug}`} title={hub.title} href={hub.href} />
              <div className={s.hubBody}>
                <StoryCard card={hub.items[0]} variant="feature" headingLevel="h3" />
                <div className={s.hubRows}>
                  {hub.items.slice(1).map((c) => (
                    <StoryCard key={c.id} card={c} variant="row" headingLevel="h3" className="first:border-t-0" />
                  ))}
                </div>
              </div>
            </section>
          ))}
        </div>
        <div className={s.rail}>
          <AdSlot id="home-sidebar" variant="rail" />
          <MostRead items={data.mostRead} headingId="home-most-read" />
          <aside aria-label="IPO watch" className={s.module}>
            <IpoWatch initial={data.ipos} />
          </aside>
        </div>
      </Container>

      <Container>
        <AdSlot id="home-bottom" />
      </Container>

      {data.lessons.length ? (
        <Container as="section" aria-labelledby="section-home-academy" className={s.band}>
          <RuleHead
            id="home-academy"
            title="Learn to trade: StockVirtue Academy"
            href={academyPath.home()}
            linkLabel={`All ${data.lessonCount} lessons`}
          />
          <p className={s.academyLead}>
            Free lessons in plain English, with charts: how the market works, how to read candles,
            support and resistance, moving averages, RSI and MACD, orders, futures and options, and
            the habits that keep losses small.
          </p>
          <div className={s.lessons}>
            {data.lessons.map((l) => (
              <LessonTile key={l.id} lesson={l} />
            ))}
          </div>
        </Container>
      ) : null}

      <Container className={s.band}>
        <HouseAd title="Practise what you read, with virtual money" playUrl={data.playUrl} />
      </Container>
    </div>
  );
}
