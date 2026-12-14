import type { Metadata } from 'next';
import Link from 'next/link';
import { getAcademy } from '@/academy/api';
import { academyPath } from '@/academy/routes';
import { LessonTile } from '@/components/academy/LessonTile';
import s from '@/components/academy/academy.module.css';
import { EmptyState } from '@/components/news/blocks';
import { Container } from '@/components/public/Container';
import { PageHead } from '@/components/public/Heads';
import { PlayBadge } from '@/components/public/PlayBadge';
import { pageMetadata, playStoreUrl } from '@/lib/metadata';
import { getSettings } from '@/lib/settings';
import { absolute, JsonLdScript } from '@/news/seo';

export const revalidate = 300;

const TITLE = 'StockVirtue Academy: free stock market lessons';
const DESCRIPTION =
  'Free lessons on the Indian stock market in plain English, with charts: candlesticks, support and resistance, moving averages, RSI, MACD, orders, futures and options, and trading psychology.';

export async function generateMetadata(): Promise<Metadata> {
  const academy = await getAcademy();
  return pageMetadata({
    title: TITLE,
    absoluteTitle: true,
    description: DESCRIPTION,
    path: academyPath.home(),
    // Nothing published yet: nothing to index.
    noindex: academy.modules.length === 0,
  });
}

/**
 * The Academy on the website (owner, 14 Dec 2026: "add the learning
 * content in the website also, which is already in the mobile"): every
 * published module and its lessons, as the admin console orders them. The
 * same lessons as the app's Academy; their quizzes stay in the app. ISR,
 * refreshed on every edit (the "academy" tag).
 */
export default async function AcademyPage() {
  const [academy, settings] = await Promise.all([getAcademy(), getSettings()]);
  const lessons = academy.modules.flatMap((m) => m.lessons);
  const charts = lessons.reduce((n, l) => n + l.charts, 0);
  const playUrl = playStoreUrl(settings);
  return (
    <>
      <PageHead
        family="site"
        title="StockVirtue Academy"
        summary="Learn how the Indian stock market works, one short lesson at a time: in plain English, with charts, and free."
        meta={
          lessons.length
            ? `${lessons.length} lessons in ${academy.modules.length} modules${charts ? ` · ${charts} charts` : ''}`
            : undefined
        }
      />
      <Container className={s.indexBody}>
        {academy.modules.length ? (
          <>
            <nav aria-label="Modules" className={s.chips}>
              {academy.modules.map((m) => (
                <a key={m.id} href={`#${m.id.replace(/_/g, '-')}`} className={s.chip}>
                  {m.title}
                </a>
              ))}
            </nav>
            {academy.modules.map((m, i) => (
              <section key={m.id} id={m.id.replace(/_/g, '-')} aria-labelledby={`module-${m.id}`} className={s.module}>
                <p className={s.moduleKicker}>Module {i + 1}</p>
                <h2 id={`module-${m.id}`} className={s.moduleTitle}>
                  {m.title}
                </h2>
                <p className={s.moduleBlurb}>{m.blurb}</p>
                <div className={s.tiles}>
                  {m.lessons.map((l, j) => (
                    <LessonTile key={l.id} lesson={l} number={j + 1} />
                  ))}
                </div>
              </section>
            ))}
          </>
        ) : (
          <EmptyState title="The lessons are on their way">
            The Academy’s lessons appear here as soon as they are published.
          </EmptyState>
        )}
        <aside aria-label="In the app" className={s.appBox}>
          <div>
            <h2 className={s.appTitle}>Take the quizzes, then practise</h2>
            <p className={s.para}>
              Every lesson ends with a short quiz in the StockVirtue app. Pass it to complete the lesson,
              then try what you learned with virtual money on real market prices: no real money, no risk.
            </p>
            <p className={s.para}>
              <Link href="/news/education" className={s.inlineLink}>
                Read our explainers
              </Link>{' '}
              for more on how markets work.
            </p>
          </div>
          <PlayBadge href={playUrl} />
        </aside>
      </Container>
      {lessons.length ? (
        <JsonLdScript
          data={{
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            name: 'StockVirtue Academy lessons',
            itemListElement: lessons.map((l, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              url: absolute(academyPath.lesson(l.id)),
              name: l.title,
            })),
          }}
        />
      ) : null}
    </>
  );
}
