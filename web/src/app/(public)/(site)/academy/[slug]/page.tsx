import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { getAcademy, getLesson } from '@/academy/api';
import { academyPath, lessonIdFromSlug, MIN_INDEXED_WORDS } from '@/academy/routes';
import { lessonFacts } from '@/components/academy/LessonTile';
import { LessonChart, LessonText } from '@/components/academy/LessonBody';
import { LessonIcon } from '@/components/academy/LessonIcon';
import s from '@/components/academy/academy.module.css';
import { Breadcrumbs } from '@/components/news/blocks';
import { Container } from '@/components/public/Container';
import { PageHead } from '@/components/public/Heads';
import { PlayBadge } from '@/components/public/PlayBadge';
import { cn } from '@/lib/utils';
import { pageMetadata, playStoreUrl } from '@/lib/metadata';
import { getSettings } from '@/lib/settings';
import { SITE } from '@/lib/site';
import { dateOnly } from '@/news/format';
import { absolute, breadcrumbJsonLd, JsonLdScript } from '@/news/seo';

export const revalidate = 300;

/** Lessons are rendered on first visit, then cached and refreshed (ISR). */
export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

/** The lesson an address names: null for an address no lesson can have. */
async function lessonFor(slug: string) {
  const id = lessonIdFromSlug(slug);
  return id ? getLesson(id) : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const lesson = await lessonFor(slug);
  if (!lesson) return { title: 'Lesson not found', robots: { index: false } };
  return pageMetadata({
    title: `${lesson.title}: ${lesson.module.title} · StockVirtue Academy`,
    absoluteTitle: true,
    description: lesson.blurb,
    path: academyPath.lesson(lesson.id),
    // Short lessons aren't indexed (the site's 300-word rule for thin pages).
    noindex: lesson.words < MIN_INDEXED_WORDS,
  });
}

/** "part-3": each card's anchor, for the contents list. */
const partId = (i: number) => `part-${i + 1}`;

/**
 * One Academy lesson (owner, 14 Dec 2026): every card of it on one page,
 * in order: notes as text, examples as boxes, charts as drawings (the
 * API's SVG, in two sizes) with their text. The contents list, then the
 * quiz pointer (the quiz is the app's), the lessons before and after it,
 * and the module's other lessons beside it from 1024 px. No ads (only the
 * news pages and the news home page take them). ISR, refreshed on every
 * edit.
 */
export default async function LessonPage({ params }: Props) {
  const { slug } = await params;
  const id = lessonIdFromSlug(slug);
  // An underscored address ("/academy/what_is_stock") goes to the hyphened one.
  if (!id && /^[a-z][a-z0-9_]{1,39}$/.test(slug)) permanentRedirect(academyPath.lesson(slug));
  const [lesson, academy, settings] = await Promise.all([
    id ? getLesson(id) : null,
    getAcademy(),
    getSettings(),
  ]);
  if (!lesson) notFound();
  const mod = academy.modules.find((m) => m.id === lesson.module.id);
  const siblings = mod?.lessons ?? [];
  const number = siblings.findIndex((l) => l.id === lesson.id) + 1;
  const headed = lesson.cards
    .map((c, i) => ({ heading: c.heading, i }))
    .filter((c) => c.heading);
  const playUrl = playStoreUrl(settings);
  const path = academyPath.lesson(lesson.id);

  return (
    <article className={s.lesson}>
      <PageHead
        family="site"
        title={lesson.title}
        summary={lesson.blurb}
        meta={`${lessonFacts(lesson)} · Updated ${dateOnly(lesson.updatedAt)}`}
        crumbs={
          <Breadcrumbs
            items={[
              { name: 'Academy', href: academyPath.home() },
              { name: lesson.module.title, href: academyPath.module(lesson.module.id) },
              { name: number ? `Lesson ${number}` : lesson.title },
            ]}
          />
        }
      />
      <Container className={s.lessonGrid}>
        <div className={s.lessonMain}>
          {headed.length > 2 ? (
            <nav aria-labelledby="lesson-contents" className={s.contents}>
              <h2 id="lesson-contents" className={s.contentsTitle}>
                In this lesson
              </h2>
              <ol className={s.contentsList}>
                {headed.map((c) => (
                  <li key={c.i}>
                    <a href={`#${partId(c.i)}`}>{c.heading}</a>
                  </li>
                ))}
              </ol>
            </nav>
          ) : null}

          {lesson.cards.map((card, i) => {
            if (card.kind === 'example') {
              return (
                <section key={i} id={partId(i)} aria-labelledby={`${partId(i)}-h`} className={s.example}>
                  <LessonIcon icon={card.icon ?? 'insights'} tint={card.tint ?? '#22C55E'} size={36} />
                  <div className={s.exampleText}>
                    <p className={s.exampleKicker}>Example</p>
                    <h2 id={`${partId(i)}-h`} className={s.partTitle}>
                      {card.heading}
                    </h2>
                    <LessonText text={card.body} />
                  </div>
                </section>
              );
            }
            return (
              <section key={i} id={partId(i)} aria-labelledby={card.heading ? `${partId(i)}-h` : undefined} className={s.part}>
                {card.heading ? (
                  <h2 id={`${partId(i)}-h`} className={s.partTitle}>
                    {card.heading}
                  </h2>
                ) : null}
                {card.kind === 'chart' ? <LessonChart chart={card.chart} /> : null}
                <LessonText text={card.body} />
              </section>
            );
          })}

          <aside aria-labelledby="lesson-quiz" className={s.quizBox}>
            <h2 id="lesson-quiz" className={s.appTitle}>
              {lesson.quizSize ? 'Check what you learned' : 'Practise what you learned'}
            </h2>
            <p className={s.para}>
              {lesson.quizSize
                ? `This lesson’s ${lesson.quizSize}-question quiz is in the StockVirtue app: pass it to complete the lesson and earn the Academy bonus, in virtual money. Then try the idea on real market prices, with no real money at risk.`
                : 'Open the StockVirtue app to try the idea on real market prices with virtual money: no real money at risk.'}
            </p>
            <PlayBadge href={playUrl} />
          </aside>

          <nav aria-label="Lessons" className={s.pager}>
            {lesson.prev ? (
              <Link href={academyPath.lesson(lesson.prev.id)} className={s.pagerLink} rel="prev">
                <span className={s.pagerDir}>Previous lesson</span>
                <span className={s.pagerTitle}>{lesson.prev.title}</span>
              </Link>
            ) : (
              <span />
            )}
            {lesson.next ? (
              <Link href={academyPath.lesson(lesson.next.id)} className={cn(s.pagerLink, s.pagerNext)} rel="next">
                <span className={s.pagerDir}>Next lesson</span>
                <span className={s.pagerTitle}>{lesson.next.title}</span>
              </Link>
            ) : null}
          </nav>
        </div>

        {siblings.length > 1 ? (
          <aside aria-labelledby="module-lessons" className={s.lessonRail}>
            <h2 id="module-lessons" className={s.contentsTitle}>
              {lesson.module.title}
            </h2>
            <ol className={s.railList}>
              {siblings.map((l, j) => (
                <li key={l.id}>
                  {l.id === lesson.id ? (
                    <span aria-current="page" className={cn(s.railItem, s.railCurrent)}>
                      <span className={s.railNumber}>{j + 1}</span>
                      {l.title}
                    </span>
                  ) : (
                    <Link href={academyPath.lesson(l.id)} className={s.railItem}>
                      <span className={s.railNumber}>{j + 1}</span>
                      {l.title}
                    </Link>
                  )}
                </li>
              ))}
            </ol>
            <Link href={academyPath.home()} className={s.inlineLink}>
              All lessons
            </Link>
          </aside>
        ) : null}
      </Container>
      <JsonLdScript
        data={[
          {
            '@context': 'https://schema.org',
            '@type': 'LearningResource',
            name: lesson.title,
            description: lesson.blurb,
            url: absolute(path),
            inLanguage: 'en-IN',
            learningResourceType: 'Lesson',
            educationalLevel: 'Beginner',
            isAccessibleForFree: true,
            timeRequired: `PT${lesson.minutes}M`,
            datePublished: lesson.createdAt,
            dateModified: lesson.updatedAt,
            isPartOf: { '@type': 'Course', name: `${lesson.module.title} · StockVirtue Academy`, url: absolute(academyPath.home()) },
            publisher: { '@type': 'Organization', name: SITE.name, url: SITE.url },
          },
          breadcrumbJsonLd([
            { name: 'Academy', path: academyPath.home() },
            { name: lesson.module.title, path: academyPath.module(lesson.module.id) },
            { name: lesson.title, path },
          ]),
        ]}
      />
    </article>
  );
}
