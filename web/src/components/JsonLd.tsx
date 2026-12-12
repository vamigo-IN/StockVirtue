import type { SiteSettings } from '@/lib/settings';
import { SITE } from '@/lib/site';
import { jsonLdHtml, ORGANIZATION_ID } from '@/news/seo';

/** An http(s) address with no spaces: the only kind listed as a profile. */
const WEB_ADDRESS = /^https?:\/\/[^\s<>"']+$/i;

/** A policy page as saved (a path on this site or an https:// address), absolute. */
function pageUrl(value: string): string | undefined {
  const v = value.trim();
  if (v.startsWith('/') && !v.startsWith('//')) return `${SITE.url}${v}`;
  return /^https:\/\/[^\s<>"']+$/i.test(v) ? v : undefined;
}

/**
 * The publisher's official profiles (sameAs): the social links under Site
 * settings › General, the other profiles under Publisher, then the app's
 * Play Store page. Each address once.
 */
export function publisherProfiles(settings: SiteSettings): string[] {
  const s = settings.social;
  const all = [
    s.twitter,
    s.facebook,
    s.instagram,
    s.linkedin,
    s.youtube,
    ...settings.config.publisher.otherProfiles.split('\n'),
    settings.playStoreUrl || SITE.playUrl,
  ];
  const out: string[] = [];
  for (const raw of all) {
    const url = raw?.trim();
    if (!url || !WEB_ADDRESS.test(url)) continue;
    if (!out.some((u) => u.toLowerCase() === url.toLowerCase())) out.push(url);
  }
  return out;
}

/**
 * The newsroom as a NewsMediaOrganization: the policy pages Google reads as
 * trust signals for news publishers (Site settings › Publisher). Stories
 * carry a short copy as their publisher, with the same @id
 * (newsArticleJsonLd), never this node beside it.
 */
export function organizationJsonLd(settings: SiteSettings) {
  const p = settings.config.publisher;
  return {
    '@context': 'https://schema.org',
    '@type': 'NewsMediaOrganization',
    '@id': ORGANIZATION_ID,
    name: SITE.name,
    legalName: SITE.company,
    url: SITE.url,
    logo: settings.config.branding.logo?.url ?? `${SITE.url}/logo.png`,
    email: settings.contactEmail || SITE.email,
    foundingDate: p.foundingDate || undefined,
    sameAs: publisherProfiles(settings),
    publishingPrinciples: pageUrl(p.editorialPolicy),
    correctionsPolicy: pageUrl(p.correctionsPolicy),
    ethicsPolicy: pageUrl(p.ethicsPolicy),
    verificationFactCheckingPolicy: pageUrl(p.factCheckingPolicy),
    ownershipFundingInfo: pageUrl(p.ownershipPage),
    masthead: pageUrl(p.teamPage),
    actionableFeedbackPolicy: pageUrl(p.feedbackPage),
  };
}

/**
 * The site-wide structured data (schema.org), on the home page only: the
 * newsroom as a NewsMediaOrganization, the website with its news search
 * (SearchAction, spec §10), and the Android app as a MobileApplication.
 *
 * Home only, as Google advises for an Organization ("You don't need to
 * include it on every page"). On a story page this node beside the story's
 * own publisher (same @id) made Google's Rich Results Test list it under
 * Articles as an "Unnamed item" missing headline, author and image.
 *
 * The app has no aggregateRating on purpose: Google's review rules forbid
 * ratings gathered on other sites (the Play Store's), and the site collects
 * none of its own.
 *
 * The tag stays exactly `<script type="application/ld+json">` with valid
 * JSON inside (privacy-e2e parses it with a regex), escaped by jsonLdHtml
 * (src/news/seo.tsx: `<`, `>`, `&`, U+2028 and U+2029), so no value can end
 * the tag early.
 */
export function JsonLd({ settings }: { settings: SiteSettings }) {
  const data = [
    organizationJsonLd(settings),
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE.name,
      url: SITE.url,
      description: SITE.description,
      publisher: { '@id': ORGANIZATION_ID },
      potentialAction: {
        '@type': 'SearchAction',
        target: {
          '@type': 'EntryPoint',
          urlTemplate: `${SITE.url}/news/search?q={search_term_string}`,
        },
        'query-input': 'required name=search_term_string',
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'MobileApplication',
      name: SITE.name,
      operatingSystem: 'ANDROID',
      applicationCategory: 'FinanceApplication',
      description: SITE.description,
      url: SITE.url,
      installUrl: SITE.playUrl,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
    },
  ];
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: jsonLdHtml(data) }}
    />
  );
}
