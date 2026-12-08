import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  type LessonCard,
  type QuizQuestion,
  storedCards,
  storedQuestions,
} from './academy-content';

/** A lesson as the app reads it: the quiz's answers stay on the server. */
export interface CatalogLesson {
  id: string;
  title: string;
  blurb: string;
  icon: string;
  tint: string;
  cards: LessonCard[];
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

interface Loaded {
  catalog: Catalog;
  lessons: Map<string, GradableLesson>;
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

  constructor(private readonly prisma: PrismaService) {}

  /** After an edit: the next read loads afresh. */
  invalidate(): void {
    this.cached = null;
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
    let newest = 0;
    const out: CatalogModule[] = modules.map((m) => {
      newest = Math.max(newest, m.updatedAt.getTime());
      return {
        id: m.id,
        title: m.title,
        blurb: m.blurb,
        lessons: m.lessons.map((l) => {
          newest = Math.max(newest, l.updatedAt.getTime());
          const quiz = storedQuestions(l.quiz);
          lessons.set(l.id, { id: l.id, title: l.title, quiz });
          return {
            id: l.id,
            title: l.title,
            blurb: l.blurb,
            icon: l.icon,
            tint: l.tint,
            cards: storedCards(l.cards),
            quizSize: quiz.length,
          };
        }),
      };
    });
    // Counts go in too: a deleted lesson leaves the newest time unchanged.
    const count = out.reduce((n, m) => n + 1 + m.lessons.length, 0);
    return {
      catalog: {
        version: `${new Date(newest).toISOString()}#${count}`,
        modules: out,
      },
      lessons,
    };
  }
}
