import Link from 'next/link';
import { academyPath } from '@/academy/routes';
import type { AcademyLessonSummary } from '@/academy/types';
import { cn } from '@/lib/utils';
import { LessonIcon } from './LessonIcon';
import s from './academy.module.css';

/** "8 min · 3 charts · quiz in the app" */
export function lessonFacts(l: AcademyLessonSummary): string {
  const parts = [`${l.minutes} min read`];
  if (l.charts) parts.push(`${l.charts} ${l.charts === 1 ? 'chart' : 'charts'}`);
  if (l.quizSize) parts.push('quiz in the app');
  return parts.join(' · ');
}

/**
 * One lesson as a card: its icon, title, summary and facts, the whole card
 * one link (the title's, stretched). Server component.
 */
export function LessonTile({
  lesson,
  number,
  kicker,
  headingLevel = 'h3',
  className,
}: {
  lesson: AcademyLessonSummary;
  /** Its place in its module, shown before the title ("Lesson 2"). */
  number?: number;
  /** A line before the title instead of the number ("Module 2 · Charts"). */
  kicker?: string;
  headingLevel?: 'h2' | 'h3' | 'h4';
  className?: string;
}) {
  const H = headingLevel;
  const above = kicker ?? (number ? `Lesson ${number}` : null);
  return (
    <article className={cn(s.tile, className)}>
      <LessonIcon icon={lesson.icon} tint={lesson.tint} />
      <div className={s.tileText}>
        {above ? <p className={s.tileKicker}>{above}</p> : null}
        <H className={s.tileTitle}>
          <Link href={academyPath.lesson(lesson.id)} className={s.stretch}>
            {lesson.title}
          </Link>
        </H>
        <p className={s.tileBlurb}>{lesson.blurb}</p>
        <p className={s.tileFacts}>{lessonFacts(lesson)}</p>
      </div>
    </article>
  );
}
