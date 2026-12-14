import type { Metadata } from 'next';
import { AdPlaceMarkers } from '@/components/ads/AdPlaceMarkers';
import { pricesOnSite } from '@/components/market/gate';
import { HeaderStatus } from '@/components/market/HeaderStatus';
import { MarketTicker } from '@/components/news/MarketTicker';
import { SectionRail } from '@/components/public/SectionRail';
import { SiteFooter } from '@/components/public/SiteFooter';
import { SiteHeader } from '@/components/public/SiteHeader';
import { logoSize, pageMetadata, playStoreUrl } from '@/lib/metadata';
import { getSettings, logoUrl } from '@/lib/settings';
import { SITE } from '@/lib/site';
import { getChrome } from '@/lib/site-content/api';
import { getTicker } from '@/market/server';
import { getCategories } from '@/news/api';

/** The news home page's title and description (Settings › Advertising › Home page). */
const NEWS_HOME_TITLE = 'Indian stock market news, live markets and trading lessons';
const NEWS_HOME_DESCRIPTION =
  'Stock market news from India and the world, live NSE and BSE prices, IPOs, commodities and free trading lessons with charts, from the StockVirtue newsroom.';

/**
 * The home page's metadata (spec §5.1.5, §9.5.1): its own canonical "/",
 * the absolute title and the share image. The app's home page keeps "StockVirtue: stock market
 * simulator for India" and the admin's site description; the news home
 * page (owner, 14 Dec 2026) is titled as a news site. It lives in this
 * layout, which only "/" uses, so the page itself needs no metadata export.
 */
export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings();
  const news = settings.config.ads.homePage !== 'app';
  const name = settings.siteTitle || SITE.name;
  return pageMetadata({
    title: news ? `${name}: ${NEWS_HOME_TITLE}` : `${name}: ${SITE.tagline}`,
    absoluteTitle: true,
    description: news ? NEWS_HOME_DESCRIPTION : settings.siteDescription || SITE.description,
    path: '/',
  });
}

/**
 * The home page family (spec §2.1, §2.5), in one of two forms, as Settings
 * › Advertising › Home page says (owner, 14 Dec 2026):
 *
 * - The news home page (`news`): the news site's chrome, as the news
 *   layout draws it (SiteHeader variant="news" with the section rail and
 *   the market status, the masthead ticker, the news footer), around
 *   NewsHomeView, which takes ads. AdPlaceMarkers outlines its ad places
 *   with #ad-places, as on the news pages.
 * - The app's home page (`app`): SiteHeader variant="home", with the
 *   MarketStatus chip only when the site-prices gate is on (spec §7.0
 *   rule 4), and SiteFooter variant="home", whose market data line also
 *   follows the gate. No ads, ever.
 *
 * No font preloads of its own: the Emerald Terminal faces are next/font
 * faces that Next preloads itself (src/lib/fonts-public.ts). The menus and
 * footer texts come from getChrome() (W7 addendum §6.4; the built-in chrome
 * until someone publishes).
 */
export default async function HomeLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [settings, ticker, chrome] = await Promise.all([getSettings(), getTicker(), getChrome()]);
  if (settings.config.ads.homePage !== 'app') {
    const categories = await getCategories().catch(() => []);
    const rail = categories.map((c) => ({ slug: c.slug, name: c.name }));
    const sectionLinks = chrome.newsRail.length ? chrome.newsRail : null;
    return (
      // As in the news layout: [data-rail="news"] sets the rail's heights.
      <div data-rail="news" style={{ display: 'contents' }}>
        <SiteHeader
          variant="news"
          logoUrl={logoUrl(settings)}
          logoSize={logoSize(settings)}
          playUrl={playStoreUrl(settings)}
          showStatus
          categories={rail}
          sectionLinks={sectionLinks}
          status={<HeaderStatus />}
          rail={<SectionRail categories={rail} links={sectionLinks} />}
          nav={chrome.primary}
          drawer={{ more: chrome.drawerMore, legal: chrome.drawerLegal }}
        />
        <MarketTicker initial={ticker} />
        <main id="main" tabIndex={-1} className="bg-paper">
          {children}
        </main>
        <AdPlaceMarkers />
        <SiteFooter
          variant="news"
          settings={settings}
          categories={categories}
          marketAttribution={ticker?.attribution}
          chrome={chrome}
        />
      </div>
    );
  }
  // The site-prices gate (spec §7.0 rule 4).
  const gateOn = pricesOnSite(ticker);
  return (
    <>
      <SiteHeader
        variant="home"
        logoUrl={logoUrl(settings)}
        logoSize={logoSize(settings)}
        playUrl={playStoreUrl(settings)}
        showStatus={gateOn}
        status={gateOn ? <HeaderStatus /> : null}
        nav={chrome.primary}
        drawer={{ more: chrome.drawerMore, legal: chrome.drawerLegal }}
      />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <SiteFooter
        variant="home"
        settings={settings}
        marketAttribution={gateOn ? ticker?.attribution : null}
        chrome={chrome}
      />
    </>
  );
}
