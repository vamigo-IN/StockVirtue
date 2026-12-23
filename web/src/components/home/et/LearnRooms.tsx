import Link from 'next/link';
import { clsx } from 'clsx';
import { academyPath } from '@/academy/routes';
import type { AcademyIndex } from '@/academy/types';
import { LessonTile } from '@/components/academy/LessonTile';
import { DeviceFrame } from '@/components/public/DeviceFrame';
import { FactText, factText } from '@/components/site-content/FactText';
import { ACADEMY_MODULES, withFacts } from '@/content/app';
import type { HomeContent } from '@/content/site/types';
import { fmtCaptureDate, resolveScreen } from '../screens';
import { ArrowRight, SectionHead } from './parts';
import e from './et.module.css';

const ACADEMY_TITLE_ID = 'home-academy-title';
const ROOMS_TITLE_ID = 'home-rooms-title';

/** One row of "The modules": its lesson count, and its place on /academy when there is one. */
type ModuleRow = { key: string; name: string; count: number; href: string | null };

/** "1 lesson", "25 lessons". */
function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The Trading Academy (Emerald Terminal): content.learning's label, heading
 * and paragraphs beside the modules and their lesson counts, then the first
 * lessons (owner, 23 Dec 2026: "enhance the Trading Academy section and
 * link the academy page we built in the website").
 *
 * - With the website's Academy (`academy`: getAcademy(), the /academy
 *   page's own cached index): its live counts (lessons, modules, charts), a
 *   button to /academy, every module row a link to its part of /academy,
 *   and "Start here": the first lesson of the first three modules, each a
 *   link to its lesson page.
 * - Without it (nothing published, or the API can't answer): the app's
 *   modules from code (ACADEMY_MODULES, F9), as before; the button still
 *   leads to /academy, which then says the lessons are on their way.
 *
 * The lesson screenshot shows when the owner has one. Server component.
 */
export function Academy({
  content,
  academy,
}: {
  content: HomeContent['learning'];
  academy: AcademyIndex | null;
}) {
  const title = factText(content.title);
  const modules: ModuleRow[] = academy
    ? academy.modules.map((m) => ({
        key: m.id,
        name: m.title,
        count: m.lessons.length,
        href: academyPath.module(m.id),
      }))
    : ACADEMY_MODULES.map((m) => ({
        key: m.label,
        name: m.label,
        count: Number.parseInt(m.value, 10) || 0,
        href: null,
      }));
  const total = modules.reduce((a, m) => a + m.count, 0);
  const max = Math.max(1, ...modules.map((m) => m.count));
  const charts = academy
    ? academy.modules.reduce((a, m) => a + m.lessons.reduce((b, l) => b + l.charts, 0), 0)
    : 0;
  const quizzes = withFacts(['F9'], 'Every lesson ends with quiz questions to answer before you move on.', null);
  const lesson = resolveScreen(content.lessonScreen, 'lesson');
  // The first lesson of the first three modules: a path from the basics on.
  const starters = academy
    ? academy.modules
        .flatMap((m, i) => {
          const first = m.lessons[0];
          return first ? [{ module: m, place: i + 1, lesson: first }] : [];
        })
        .slice(0, 3)
    : [];
  return (
    <section className={clsx(e.section, e.mint)} aria-labelledby={ACADEMY_TITLE_ID}>
      <div className="sv-container">
        <SectionHead id={ACADEMY_TITLE_ID} label={content.label} title={title ?? content.label} />
        <div className={e.split}>
          <div className={e.prose}>
            {content.paragraphs.map((p, i) => (
              <FactText key={i} as="p" field={p} />
            ))}
            {academy ? (
              <ul className={e.academyFacts} aria-label="The Academy in numbers">
                <li>
                  <strong>{total}</strong> {total === 1 ? 'lesson' : 'lessons'}
                </li>
                <li>
                  <strong>{modules.length}</strong> {modules.length === 1 ? 'module' : 'modules'}
                </li>
                {charts ? (
                  <li>
                    <strong>{charts}</strong> {charts === 1 ? 'chart' : 'charts'}
                  </li>
                ) : null}
                <li>Free to read</li>
              </ul>
            ) : null}
            <div className={e.ctas}>
              <Link href={academyPath.home()} className={e.academyCta}>
                {academy ? `Browse all ${total} lessons` : 'Browse the lessons'}
                <ArrowRight />
              </Link>
            </div>
            {lesson ? (
              <DeviceFrame
                screen={lesson}
                size="md"
                caption={`A lesson in the app, captured on ${fmtCaptureDate(lesson.captured)}.`}
              />
            ) : null}
          </div>
          {modules.length ? (
            <div className={e.box}>
              <div className={e.boxHead}>
                <h3 className={e.boxTitle}>The modules</h3>
                {/* With the live index the counts are the chips beside the box. */}
                {academy ? null : (
                  <span className={e.panelMeta}>
                    {count(modules.length, 'module', 'modules')} · {count(total, 'lesson', 'lessons')}
                  </span>
                )}
              </div>
              <ol className={e.modules}>
                {modules.map((m, i) => {
                  const row = (
                    <>
                      <span className={e.moduleNo}>{String(i + 1).padStart(2, '0')}</span>
                      <span className={e.moduleName}>{m.name}</span>
                      <span className={e.moduleCount}>
                        <span className={e.moduleBar} aria-hidden="true">
                          <span style={{ width: `${(m.count / max) * 100}%` }} />
                        </span>
                        {m.count}
                      </span>
                    </>
                  );
                  return m.href ? (
                    <li key={m.key} className={clsx(e.module, e.moduleLinked)}>
                      <Link
                        href={m.href}
                        className={e.moduleLink}
                        aria-label={`${m.name}: ${count(m.count, 'lesson', 'lessons')}`}
                      >
                        {row}
                        <span className={e.moduleGo} aria-hidden="true">
                          <ArrowRight />
                        </span>
                      </Link>
                    </li>
                  ) : (
                    <li key={m.key} className={e.module}>
                      {row}
                    </li>
                  );
                })}
              </ol>
              {quizzes ? <p className={e.boxFoot}>{quizzes}</p> : null}
            </div>
          ) : null}
        </div>
        {starters.length ? (
          <div className={e.academyStart}>
            <div className={e.academyStartHead}>
              <h3 className={e.h3}>Start here</h3>
              <Link href={academyPath.home()} className={e.moreLink}>
                See all lessons
                <ArrowRight />
              </Link>
            </div>
            <div className={e.academyTiles}>
              {starters.map((s) => (
                <LessonTile
                  key={s.lesson.id}
                  lesson={s.lesson}
                  kicker={`Module ${s.place} · ${s.module.title}`}
                  headingLevel="h4"
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * How a room works, in four steps (interface strings, F11). Checked against
 * the app: rooms are private (a 6-character invite code) or public, and a
 * tournament has a start and an end (backend rooms.service.ts, the app's
 * join-by-code screen); each member's return counts from when they joined,
 * or from a tournament's start (rooms-lifecycle.service.ts re-captures the
 * baseline at the bell) and is a percentage of their own starting value
 * (so accounts of any size compete evenly); credits received are taken
 * out before ranking.
 * Words only: no leaderboard, no people, no figures.
 */
const ROOM_STEPS = withFacts(
  ['F11'],
  [
    {
      title: 'Create a room',
      body: 'Keep it private for friends or make it public. A tournament also has a start and an end time.',
    },
    {
      title: 'Share the invite code',
      body: 'Friends join a private room with its six-character code. Anyone can join a public one.',
    },
    {
      title: 'Trade as you normally would',
      body: 'Everyone trades from their own account. Returns count from when each person joins, or from a tournament’s start.',
    },
    {
      title: 'Ranked on trading returns',
      body: 'Returns are in per cent, so a bigger account has no head start, and bonuses and other credits don’t count.',
    },
  ],
  null,
);

/**
 * Rooms and leaderboards (Emerald Terminal): content.learning.board (label,
 * heading, the text from 768 px and the phone sentence below it, the link
 * to /features#learning) beside "How a room works" on the emerald ground:
 * four numbered steps in words (F11). No leaderboard: the public site never
 * shows made-up traders, or real readers' names and returns. Server
 * component.
 */
export function Rooms({ content }: { content: HomeContent['learning']['board'] }) {
  return (
    <section className={clsx(e.section, e.white)} aria-labelledby={ROOMS_TITLE_ID}>
      <div className="sv-container">
        <div className={e.split}>
          <div>
            <SectionHead id={ROOMS_TITLE_ID} label={content.label} title={content.title} />
            <div className={e.prose}>
              <FactText as="p" field={content.body} className={e.tabletUp} />
              <FactText as="p" field={content.phoneBody} className={e.phoneOnly} />
            </div>
            <Link href="/features#learning" className={e.moreLink}>
              {content.linkLabel}
              <ArrowRight />
            </Link>
          </div>
          {ROOM_STEPS ? (
            <div className={clsx('sv-emerald', e.board)}>
              <h3 className={e.h3}>A room, step by step</h3>
              <ol className={e.roomSteps}>
                {ROOM_STEPS.map((s, i) => (
                  <li key={s.title} className={e.roomStep}>
                    <span className={e.roomNum} aria-hidden="true">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <div>
                      <h4 className={e.roomTitle}>{s.title}</h4>
                      <p className={e.roomBody}>{s.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
