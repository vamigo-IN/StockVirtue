import { Injectable, Optional } from '@nestjs/common';
import { SiteRevalidator } from '../newsroom/public/site-revalidator';
import { PrismaService } from '../prisma/prisma.service';
import { type ChartScene, chartScene } from './academy-chart';
import { chartSvg } from './academy-chart-svg';
import {
  type LessonCard,
  type QuizQuestion,
  cardWords,
  storedCards,
  storedQuestions,
} from './academy-content';

/**
 * A card as the app reads it: a chart card carries its chart worked out
 * for drawing (academy-chart.ts), not as the admin console stores it.
 */
export type CatalogCard = Omit<LessonCard, 'chart' | 'chartDraft'> & {
  chart?: ChartScene;
};

/** A lesson as the app reads it: the quiz's answers stay on the server. */
export interface CatalogLesson {
  id: string;
  title: string;
  blurb: string;
  icon: string;
  tint: string;
  cards: CatalogCard[];
  /** Questions in the quick quiz; 0: the lesson completes once read. */
  quizSize: number;
}

export interface CatalogModule {
  id: string;
  title: string;
  blurb: string;
  lessons: CatalogLesson[];
}

/** GET /learn/catalog: every published module and lesson, in order. */
export interface Catalog {
  /** Changes whenever the content does (the newest edit's time). */
  version: string;
  modules: CatalogModule[];
}

/** A published lesson, its quiz with the answers, for grading. */
export interface GradableLesson {
  id: string;
  title: string;
  quiz: QuizQuestion[];
}

/** A lesson in the website's Academy index (GET /api/v1/site/academy). */
export interface PublicLessonSummary {
  id: string;
  title: string;
  blurb: string;
  icon: string;
  tint: string;
  /** Words in its cards (the website indexes lessons of 300 and more). */
  words: number;
  charts: number;
  /** Minutes to read it, charts included. */
  minutes: number;
  quizSize: number;
  createdAt: string;
  updatedAt: string;
}

export interface PublicAcademy {
  version: string;
  modules: {
    id: string;
    title: string;
    blurb: string;
    lessons: PublicLessonSummary[];
  }[];
}

/** A card on the website: a chart comes drawn, in two sizes. */
export type PublicCard =
  | {
      kind: 'note' | 'example';
      heading: string;
      body: string;
      icon?: string;
      tint?: string;
    }
  | {
      kind: 'chart';
      heading: string;
      body: string;
      chart: { alt: string; wide: string; narrow: string };
    };

/** One lesson's page on the website (GET /api/v1/site/academy/lessons/:id). */
export interface PublicLesson extends PublicLessonSummary {
  module: { id: string; title: string };
  cards: PublicCard[];
  /** The lessons before and after it, across the whole Academy. */
  prev: { id: string; title: string } | null;
  next: { id: string; title: string } | null;
}

interface LoadedLesson {
  summary: PublicLessonSummary;
  module: { id: string; title: string };
  cards: LessonCard[];
}

interface Loaded {
  catalog: Catalog;
  lessons: Map<string, GradableLesson>;
  /** The website's view, in Academy order. */
  site: PublicAcademy;
  pages: LoadedLesson[];
  /** Lesson pages drawn so far (charts are drawn once per load). */
  drawn: Map<string, PublicLesson>;
}

/** About 200 words a minute, and half a minute for each chart. */
function readingMinutes(words: number, charts: number): number {
  return Math.max(2, Math.round(words / 200 + charts * 0.5));
}

/** The content changes only from the admin console, which clears this. */
const CACHE_MS = 60_000;

/**
 * The Trading Academy's lessons as the app sees them (owner, 8 Dec 2026:
 * written in the admin console, kept in the database). Only published
 * lessons in published modules count: they're what the app lists, what a
 * quiz can be taken for, and what "every lesson" means for the Academy
 * graduate badge.
 */
@Injectable()
export class AcademyCatalogService {
  private cached: { at: number; value: Promise<Loaded> } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly site?: SiteRevalidator,
  ) {}

  /**
   * After an edit: the next read loads afresh, and the website refreshes
   * its Academy pages within seconds (else at their own 5 minutes).
   */
  invalidate(): void {
    this.cached = null;
    this.site?.schedule('academy edit', ['academy']);
  }

  /** The website's Academy index: published modules and lessons. */
  async publicAcademy(): Promise<PublicAcademy> {
    return (await this.loaded()).site;
  }

  /** A published lesson's page for the website; null when there's none. */
  async publicLesson(id: string): Promise<PublicLesson | null> {
    const loaded = await this.loaded();
    const hit = loaded.drawn.get(id);
    if (hit) return hit;
    const at = loaded.pages.findIndex((p) => p.summary.id === id);
    if (at < 0) return null;
    const page = loaded.pages[at];
    const near = (i: number) => {
      const p = loaded.pages[i];
      return p ? { id: p.summary.id, title: p.summary.title } : null;
    };
    const lesson: PublicLesson = {
      ...page.summary,
      module: page.module,
      cards: page.cards.map((c): PublicCard => {
        if (c.kind === 'chart' && c.chart) {
          const scene = chartScene(c.chart);
          return {
            kind: 'chart',
            heading: c.heading,
            body: c.body,
            chart: {
              alt: scene.alt,
              wide: chartSvg(scene, 'wide'),
              narrow: chartSvg(scene, 'narrow'),
            },
          };
        }
        return {
          kind: c.kind === 'example' ? 'example' : 'note',
          heading: c.heading,
          body: c.body,
          ...(c.kind === 'example' ? { icon: c.icon, tint: c.tint } : {}),
        };
      }),
      prev: near(at - 1),
      next: near(at + 1),
    };
    loaded.drawn.set(id, lesson);
    return lesson;
  }

  async catalog(): Promise<Catalog> {
    return (await this.loaded()).catalog;
  }

  /** A published lesson, for its quiz; null when there's no such lesson. */
  async lesson(id: string): Promise<GradableLesson | null> {
    return (await this.loaded()).lessons.get(id) ?? null;
  }

  async publishedLessonIds(): Promise<string[]> {
    return [...(await this.loaded()).lessons.keys()];
  }

  async totalLessons(): Promise<number> {
    return (await this.loaded()).lessons.size;
  }

  /** Any lesson's title, published or not (wallet notes); null if deleted. */
  async lessonTitle(id: string): Promise<string | null> {
    const published = (await this.loaded()).lessons.get(id);
    if (published) return published.title;
    const row = await this.prisma.academyLesson.findUnique({
      where: { id },
      select: { title: true },
    });
    return row?.title ?? null;
  }

  private loaded(): Promise<Loaded> {
    const now = Date.now();
    if (this.cached && now - this.cached.at < CACHE_MS) {
      return this.cached.value;
    }
    const value = this.load();
    this.cached = { at: now, value };
    // A failed load isn't kept: the next read tries again.
    value.catch(() => {
      if (this.cached?.value === value) this.cached = null;
    });
    return value;
  }

  private async load(): Promise<Loaded> {
    const modules = await this.prisma.academyModule.findMany({
      where: { published: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      include: {
        lessons: {
          where: { published: true },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        },
      },
    });
    const lessons = new Map<string, GradableLesson>();
    const pages: LoadedLesson[] = [];
    const site: PublicAcademy['modules'] = [];
    let newest = 0;
    const out: CatalogModule[] = modules.map((m) => {
      newest = Math.max(newest, m.updatedAt.getTime());
      const siteLessons: PublicLessonSummary[] = [];
      site.push({ id: m.id, title: m.title, blurb: m.blurb, lessons: siteLessons });
      return {
        id: m.id,
        title: m.title,
        blurb: m.blurb,
        lessons: m.lessons.map((l) => {
          newest = Math.max(newest, l.updatedAt.getTime());
          const quiz = storedQuestions(l.quiz);
          lessons.set(l.id, { id: l.id, title: l.title, quiz });
          const cards = storedCards(l.cards);
          const words = cardWords(cards);
          const charts = cards.filter((c) => c.kind === 'chart').length;
          const summary: PublicLessonSummary = {
            id: l.id,
            title: l.title,
            blurb: l.blurb,
            icon: l.icon,
            tint: l.tint,
            words,
            charts,
            minutes: readingMinutes(words, charts),
            quizSize: quiz.length,
            createdAt: l.createdAt.toISOString(),
            updatedAt: l.updatedAt.toISOString(),
          };
          siteLessons.push(summary);
          pages.push({ summary, module: { id: m.id, title: m.title }, cards });
          return {
            id: l.id,
            title: l.title,
            blurb: l.blurb,
            icon: l.icon,
            tint: l.tint,
            cards: cards.map(
              ({ chart, chartDraft: _draft, ...card }): CatalogCard =>
                chart ? { ...card, chart: chartScene(chart) } : card,
            ),
            quizSize: quiz.length,
          };
        }),
      };
    });
    // Counts go in too: a deleted lesson leaves the newest time unchanged.
    const count = out.reduce((n, m) => n + 1 + m.lessons.length, 0);
    const version = `${new Date(newest).toISOString()}#${count}`;
    return {
      catalog: { version, modules: out },
      lessons,
      site: { version, modules: site.filter((m) => m.lessons.length) },
      pages,
      drawn: new Map(),
    };
  }
}
