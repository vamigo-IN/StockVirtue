'use client';

/* eslint-disable @next/next/no-img-element -- ad pictures come from anywhere (https) */
import { clsx } from 'clsx';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AD_LABEL, DESKTOP_QUERY, type AdCreative, type LiveAd } from '@/ads/placements';
import { CONSENT_EVENT, isCurrentConsent, readConsent } from '@/lib/consent';
import s from './ads.module.css';

type AdsWindow = Window & { adsbygoogle?: unknown[] };

/**
 * Pages under /news that take no ads (as ConsentScripts): the news 404 and
 * data-no-ads (NoAds: pages search engines are asked not to index).
 */
const NO_ADS = '[data-news-404], [data-no-ads]';

/**
 * Whether the visitor's current cookie choice allows advertising cookies:
 * null until mounted (the server knows nothing of the choice), then live
 * with every new answer in the banner.
 */
function useAdvertising(version: number): boolean | null {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () => {
      const c = readConsent();
      setAllowed(isCurrentConsent(c, version) ? !!c?.advertising : false);
    };
    read();
    window.addEventListener(CONSENT_EVENT, read);
    return () => window.removeEventListener(CONSENT_EVENT, read);
  }, [version]);
  return allowed;
}

/** Whether `query` matches: null until mounted, then live. */
function useMedia(query: string): boolean | null {
  const [match, setMatch] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setMatch(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);
  return match;
}

const external = (href: string) => /^https:\/\//i.test(href);

function Linked({ href, children }: { href: string; children: React.ReactNode }) {
  if (!href) return <>{children}</>;
  return external(href) ? (
    <a href={href} target="_blank" rel="sponsored noopener" className={s.creative}>
      {children}
    </a>
  ) : (
    <a href={href} rel="sponsored" className={s.creative}>
      {children}
    </a>
  );
}

/** A Google AdSense unit; the script itself is ConsentScripts' (news pages, consent rules). */
function Adsense({ client, creative }: { client: string; creative: Extract<AdCreative, { type: 'adsense' }> }) {
  const ref = useRef<HTMLModElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.dataset.pushed) return;
    el.dataset.pushed = '1';
    try {
      const w = window as AdsWindow;
      (w.adsbygoogle = w.adsbygoogle || []).push({});
    } catch {
      // AdSense refused this unit (size, policy): the box stays empty.
    }
  }, []);
  const inArticle = creative.format === 'in-article';
  return (
    <ins
      ref={ref}
      className={clsx('adsbygoogle', s.adsense)}
      style={inArticle ? { display: 'block', textAlign: 'center' } : { display: 'block' }}
      data-ad-client={client}
      data-ad-slot={creative.slot}
      data-ad-format={inArticle ? 'fluid' : creative.format}
      {...(inArticle ? { 'data-ad-layout': 'in-article' } : { 'data-full-width-responsive': 'true' })}
    />
  );
}

/** Ad code in a sandboxed frame: its scripts run, but never with this site's cookies or page. */
function CodeFrame({ code, height, title }: { code: string; height: number; title: string }) {
  const doc =
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank">' +
    '<style>html,body{margin:0;padding:0;background:transparent}body{display:flex;justify-content:center;align-items:flex-start}</style>' +
    `</head><body>${code}</body></html>`;
  return (
    <iframe
      title={title}
      srcDoc={doc}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      loading="lazy"
      referrerPolicy="strict-origin-when-cross-origin"
      className={s.frame}
      style={{ height }}
    />
  );
}

function Video({ creative }: { creative: Extract<AdCreative, { type: 'video' }> }) {
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  return (
    <Linked href={creative.link}>
      <video
        src={creative.videoUrl}
        poster={creative.posterUrl || undefined}
        width={creative.width ?? undefined}
        height={creative.height ?? undefined}
        muted
        loop
        playsInline
        autoPlay={reduced === false}
        controls={reduced === true}
        preload="metadata"
      />
    </Linked>
  );
}

/**
 * One ad on a news page, under its "Advertisement" label (AdSlot decides
 * which). Pictures and videos render with the page (shown or hidden for
 * phones/computers by CSS, so nothing jumps); AdSense, embeds and code
 * appear once the page is open in the browser, on the right device only,
 * and only as the visitor's cookie choice allows:
 * - AdSense: as the site's AdSense rule (advertising consent, else
 *   non-personalised ads when Settings › Advertising allows them);
 * - embeds and code: advertising consent (they are other companies' pages);
 * - pictures and videos: always (they are files, with a link).
 * Never on the news 404 or a page marked NoAds. The box keeps
 * `data-ad-place` for #ad-places.
 */
export function AdUnit({
  ad,
  label,
  adsenseClient,
  withoutConsent,
  consentVersion,
  className,
  variant,
}: {
  ad: LiveAd;
  /** The place's name, for #ad-places and the frame's title. */
  label: string;
  adsenseClient: string;
  withoutConsent: 'non_personalised' | 'off';
  consentVersion: number;
  className?: string;
  /** Where it sits: inside a story's text, or in a side column. */
  variant?: 'story' | 'rail';
}) {
  const c = ad.creative;
  const fileAd = c.type === 'image' || c.type === 'video';
  const advertising = useAdvertising(consentVersion);
  const desktop = useMedia(DESKTOP_QUERY);
  const [blocked, setBlocked] = useState(false);
  // Checked again on every page change: the news layout's banner stays
  // mounted while the pages under it come and go.
  const pathname = usePathname();
  useEffect(() => {
    setBlocked(!!document.querySelector(NO_ADS));
  }, [pathname]);

  const box = clsx(
    s.place,
    s.box,
    variant === 'story' && s.inStory,
    variant === 'rail' && s.inRail,
    fileAd && ad.device === 'desktop' && s.desktopOnly,
    fileAd && ad.device === 'mobile' && s.mobileOnly,
    className,
  );
  const marker = { 'data-ad-place': ad.id, 'data-ad-label': label } as const;

  let show: boolean;
  if (blocked) show = false;
  else if (fileAd) show = true;
  else {
    const deviceOk = ad.device === 'all' ? desktop !== null : ad.device === 'desktop' ? desktop === true : desktop === false;
    const consentOk =
      c.type === 'adsense'
        ? !!adsenseClient && (advertising === true || (advertising === false && withoutConsent === 'non_personalised'))
        : advertising === true;
    show = deviceOk && consentOk;
  }
  if (!show) return <div {...marker} hidden className={clsx(s.place, className)} />;

  return (
    <aside {...marker} data-ad-live="" aria-label={AD_LABEL} className={box}>
      <span className={s.label}>{AD_LABEL}</span>
      {c.type === 'image' ? (
        <Linked href={c.link}>
          <img
            src={c.imageUrl}
            alt={c.alt}
            width={c.width ?? undefined}
            height={c.height ?? undefined}
            loading="lazy"
            decoding="async"
          />
        </Linked>
      ) : c.type === 'video' ? (
        <Video creative={c} />
      ) : c.type === 'adsense' ? (
        <Adsense client={adsenseClient} creative={c} />
      ) : c.type === 'embed' ? (
        <iframe
          title={`${AD_LABEL}: ${label}`}
          src={c.url}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          className={s.frame}
          style={{ height: c.height }}
        />
      ) : (
        <CodeFrame code={c.code} height={c.height} title={`${AD_LABEL}: ${label}`} />
      )}
    </aside>
  );
}
