import { Injectable } from '@nestjs/common';
import { AcademyLesson, AcademyModule, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { cardsToStore, storedQuestions } from './academy-content';
import { AcademyCatalogService } from './academy-catalog.service';
import type { LessonInput, ModuleInput } from './academy-forms';

/** Someone saved the same module or lesson after this form was drawn. */
export class StaleEdit extends Error {}

/** The change can't be made (an id taken, a module not empty...). */
export class EditRefused extends Error {}

export interface AdminLesson extends AcademyLesson {
  /** People who completed it. */
  learners: number;
  quizSize: number;
  cardCount: number;
}

export interface AdminModule extends AcademyModule {
  lessons: AdminLesson[];
}

const ORDER = [{ position: 'asc' as const }, { id: 'asc' as const }];

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function isUniqueClash(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * The admin console's Academy editor (owner, 8 Dec 2026): modules and
 * lessons are added, changed, reordered, hidden and deleted here. Every
 * save names the version it was drawn from, so two people editing the same
 * lesson can't overwrite each other unseen. Lesson ids never change: the
 * progress, quiz attempts and bonuses of everyone who took a lesson are
 * keyed by its id.
 */
@Injectable()
export class AcademyEditorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: AcademyCatalogService,
  ) {}

  /** Every module and lesson, published or not, in order. */
  async tree(): Promise<AdminModule[]> {
    const [modules, learners] = await Promise.all([
      this.prisma.academyModule.findMany({
        orderBy: ORDER,
        include: { lessons: { orderBy: ORDER } },
      }),
      this.prisma.lessonProgress.groupBy({
        by: ['lessonId'],
        _count: { _all: true },
      }),
    ]);
    const done = new Map(learners.map((l) => [l.lessonId, l._count._all]));
    return modules.map((m) => ({
      ...m,
      lessons: m.lessons.map((l) => ({
        ...l,
        learners: done.get(l.id) ?? 0,
        quizSize: storedQuestions(l.quiz).length,
        cardCount: Array.isArray(l.cards) ? l.cards.length : 0,
      })),
    }));
  }

  module(id: string): Promise<AcademyModule | null> {
    return this.prisma.academyModule.findUnique({ where: { id } });
  }

  lesson(id: string): Promise<AcademyLesson | null> {
    return this.prisma.academyLesson.findUnique({ where: { id } });
  }

  async modules(): Promise<AcademyModule[]> {
    return this.prisma.academyModule.findMany({ orderBy: ORDER });
  }

  /** People who completed [lessonId]. */
  learners(lessonId: string): Promise<number> {
    return this.prisma.lessonProgress.count({ where: { lessonId } });
  }

  async createModule(input: ModuleInput): Promise<AcademyModule> {
    if (await this.module(input.id)) {
      throw new EditRefused(
        `There's already a module with the id "${input.id}".`,
      );
    }
    const last = await this.prisma.academyModule.aggregate({
      _max: { position: true },
    });
    try {
      const row = await this.prisma.academyModule.create({
        data: {
          id: input.id,
          title: input.title,
          blurb: input.blurb,
          published: input.published,
          position: (last._max.position ?? 0) + 1,
        },
      });
      return row;
    } catch (err) {
      if (isUniqueClash(err)) {
        throw new EditRefused(
          `There's already a module with the id "${input.id}".`,
        );
      }
      throw err;
    } finally {
      this.catalog.invalidate();
    }
  }

  async updateModule(
    id: string,
    input: ModuleInput,
    version: Date,
  ): Promise<void> {
    const res = await this.prisma.academyModule.updateMany({
      where: { id, updatedAt: version },
      data: {
        title: input.title,
        blurb: input.blurb,
        published: input.published,
      },
    });
    this.catalog.invalidate();
    if (res.count === 0) await this.explainMiss('module', id);
  }

  async deleteModule(id: string): Promise<void> {
    const lessons = await this.prisma.academyLesson.count({
      where: { moduleId: id },
    });
    if (lessons > 0) {
      throw new EditRefused(
        `This module still has ${lessons} lesson${lessons === 1 ? '' : 's'}: move them to another module or delete them first.`,
      );
    }
    await this.prisma.academyModule.deleteMany({ where: { id } });
    this.catalog.invalidate();
  }

  async moveModule(id: string, direction: 'up' | 'down'): Promise<void> {
    const rows = await this.prisma.academyModule.findMany({
      orderBy: ORDER,
      select: { id: true, position: true },
    });
    await this.reorder(rows, id, direction, (rowId, position) =>
      this.prisma.academyModule.update({
        where: { id: rowId },
        data: { position },
      }),
    );
  }

  async createLesson(input: LessonInput): Promise<AcademyLesson> {
    if (!(await this.module(input.moduleId))) {
      throw new EditRefused('That module no longer exists.');
    }
    if (await this.lesson(input.id)) {
      throw new EditRefused(
        `There's already a lesson with the id "${input.id}".`,
      );
    }
    try {
      return await this.prisma.academyLesson.create({
        data: {
          id: input.id,
          moduleId: input.moduleId,
          title: input.title,
          blurb: input.blurb,
          icon: input.icon,
          tint: input.tint,
          published: input.published,
          cards: json(cardsToStore(input.cards)),
          quiz: json(input.quiz),
          position: await this.nextLessonPosition(input.moduleId),
        },
      });
    } catch (err) {
      if (isUniqueClash(err)) {
        throw new EditRefused(
          `There's already a lesson with the id "${input.id}".`,
        );
      }
      throw err;
    } finally {
      this.catalog.invalidate();
    }
  }

  async updateLesson(
    id: string,
    input: LessonInput,
    version: Date,
  ): Promise<void> {
    const current = await this.lesson(id);
    if (!current) throw new EditRefused('That lesson no longer exists.');
    const moved = current.moduleId !== input.moduleId;
    if (moved && !(await this.module(input.moduleId))) {
      throw new EditRefused('That module no longer exists.');
    }
    const res = await this.prisma.academyLesson.updateMany({
      where: { id, updatedAt: version },
      data: {
        moduleId: input.moduleId,
        title: input.title,
        blurb: input.blurb,
        icon: input.icon,
        tint: input.tint,
        published: input.published,
        cards: json(cardsToStore(input.cards)),
        quiz: json(input.quiz),
        // Moved to another module: it goes last there.
        ...(moved
          ? { position: await this.nextLessonPosition(input.moduleId) }
          : {}),
      },
    });
    this.catalog.invalidate();
    if (res.count === 0) await this.explainMiss('lesson', id);
  }

  /**
   * Deletes a lesson. Who completed it keeps that record (and any bonus
   * paid); it just stops counting towards the Academy.
   */
  async deleteLesson(id: string): Promise<void> {
    await this.prisma.academyLesson.deleteMany({ where: { id } });
    this.catalog.invalidate();
  }

  async moveLesson(id: string, direction: 'up' | 'down'): Promise<void> {
    const lesson = await this.lesson(id);
    if (!lesson) throw new EditRefused('That lesson no longer exists.');
    const rows = await this.prisma.academyLesson.findMany({
      where: { moduleId: lesson.moduleId },
      orderBy: ORDER,
      select: { id: true, position: true },
    });
    await this.reorder(rows, id, direction, (rowId, position) =>
      this.prisma.academyLesson.update({
        where: { id: rowId },
        data: { position },
      }),
    );
  }

  private async nextLessonPosition(moduleId: string): Promise<number> {
    const last = await this.prisma.academyLesson.aggregate({
      where: { moduleId },
      _max: { position: true },
    });
    return (last._max.position ?? 0) + 1;
  }

  /**
   * Swaps [id] with its neighbour and numbers the list 1, 2, 3... again, in
   * one transaction.
   */
  private async reorder(
    rows: { id: string; position: number }[],
    id: string,
    direction: 'up' | 'down',
    write: (id: string, position: number) => Prisma.PrismaPromise<unknown>,
  ): Promise<void> {
    const at = rows.findIndex((r) => r.id === id);
    const to = direction === 'up' ? at - 1 : at + 1;
    if (at < 0 || to < 0 || to >= rows.length) return;
    const order = rows.map((r) => r.id);
    [order[at], order[to]] = [order[to], order[at]];
    const writes = order
      .map((rowId, i) => ({ rowId, position: i + 1 }))
      .filter(({ rowId, position }) => {
        const before = rows.find((r) => r.id === rowId);
        return before?.position !== position;
      })
      .map(({ rowId, position }) => write(rowId, position));
    if (writes.length) await this.prisma.$transaction(writes);
    this.catalog.invalidate();
  }

  /** A guarded update changed nothing: gone, or saved by someone else. */
  private async explainMiss(kind: 'module' | 'lesson', id: string) {
    const exists =
      kind === 'module' ? await this.module(id) : await this.lesson(id);
    if (!exists) throw new EditRefused(`That ${kind} no longer exists.`);
    throw new StaleEdit(
      `Someone saved this ${kind} after you opened it. Your changes are below: check them against the latest version and save again.`,
    );
  }
}
