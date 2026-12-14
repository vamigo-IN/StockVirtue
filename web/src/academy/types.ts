/**
 * The Trading Academy on the website (GET /api/v1/site/academy), as the
 * API sends it (backend/src/learn/academy-catalog.service.ts). Lessons are
 * written in the admin console; the app shows the same lessons.
 */

export interface AcademyLessonSummary {
  /** The lesson's id ("what_is_stock"); its address uses hyphens (lessonPath). */
  id: string;
  title: string;
  blurb: string;
  /** An app icon name (academy_icons.dart); the website maps a few (LessonIcon). */
  icon: string;
  /** "#RRGGBB". */
  tint: string;
  /** Words in the lesson (indexed, like a story, from 300). */
  words: number;
  charts: number;
  minutes: number;
  /** Questions in its quiz, taken in the app. */
  quizSize: number;
  createdAt: string;
  updatedAt: string;
}

export interface AcademyModule {
  id: string;
  title: string;
  blurb: string;
  lessons: AcademyLessonSummary[];
}

export interface AcademyIndex {
  version: string;
  modules: AcademyModule[];
}

/** A chart, drawn by the API: two SVGs (computers and phones) and its description. */
export interface AcademyChart {
  alt: string;
  wide: string;
  narrow: string;
}

export type AcademyCard =
  | {
      kind: 'note' | 'example';
      heading: string;
      body: string;
      icon?: string;
      tint?: string;
    }
  | { kind: 'chart'; heading: string; body: string; chart: AcademyChart };

export interface AcademyLesson extends AcademyLessonSummary {
  module: { id: string; title: string };
  cards: AcademyCard[];
  prev: { id: string; title: string } | null;
  next: { id: string; title: string } | null;
}
