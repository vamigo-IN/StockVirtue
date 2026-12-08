import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AchievementsService } from '../achievements/achievements.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AcademyCatalogService,
  GradableLesson,
} from './academy-catalog.service';
import { withoutAnswers } from './academy-content';
import { BonusView, LearningRewardsService } from './learning-rewards.service';

/**
 * Server-side Academy progress. This service persists *completion* and *quiz
 * attempts* so progress is server-authoritative, syncs across devices, and
 * feeds learning achievements. Since 8 Dec 2026 it also serves and grades
 * each lesson's quick quiz: passing one completes the lesson and earns its
 * bonus. The lessons themselves are written in the admin console
 * (AcademyCatalogService); only published ones count.
 */
@Injectable()
export class LearnService {
  private readonly logger = new Logger(LearnService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly achievements: AchievementsService,
    private readonly rewards: LearningRewardsService,
    private readonly catalog: AcademyCatalogService,
  ) {}

  /// The caller's completed lessons + best quiz score per lesson, the bonus
  /// on offer and the bonuses earned (older apps ignore the last two).
  async getProgress(userId: string): Promise<{
    completedLessons: string[];
    totalLessons: number;
    quizzes: { lessonId: string; bestScore: number; total: number }[];
    bonus: Omit<BonusView, 'state'>;
    rewards: { lessonId: string; amount: number; claimed: boolean }[];
  }> {
    const [completed, bestScores, rewards, totalLessons] = await Promise.all([
      this.completedIds(userId),
      this.prisma.quizAttempt.groupBy({
        by: ['lessonId', 'total'],
        where: { userId },
        _max: { score: true },
      }),
      this.rewards.progress(userId),
      this.catalog.totalLessons(),
    ]);
    return {
      completedLessons: completed,
      totalLessons,
      quizzes: bestScores.map((q) => ({
        lessonId: q.lessonId,
        bestScore: q._max.score ?? 0,
        total: q.total,
      })),
      ...rewards,
    };
  }

  /// A published lesson with a quiz; 404 otherwise.
  private async quizFor(lessonId: string): Promise<GradableLesson> {
    const lesson = await this.catalog.lesson(lessonId);
    if (!lesson || lesson.quiz.length === 0) {
      throw new NotFoundException(`No quiz for lesson "${lessonId}"`);
    }
    return lesson;
  }

  /// A lesson's quick quiz, without the answers, and its bonus.
  async getQuiz(userId: string, lessonId: string) {
    const lesson = await this.quizFor(lessonId);
    return {
      lessonId,
      title: lesson.title,
      questions: withoutAnswers(lesson.quiz),
      bonus: await this.rewards.view(userId, lessonId),
    };
  }

  /**
   * Grades an attempt (every answer must be right to pass, as before). A pass
   * completes the lesson and earns its bonus. Until then the reply says only
   * which answers were wrong — the right ones and why come with the pass, so
   * a retry is still a test.
   */
  async submitQuiz(userId: string, lessonId: string, answers: number[]) {
    const questions = (await this.quizFor(lessonId)).quiz;
    const total = questions.length;
    if (answers.length !== total) {
      throw new BadRequestException(`Answer all ${total} questions.`);
    }
    questions.forEach((q, i) => {
      if (answers[i] >= q.options.length) {
        throw new BadRequestException(
          `Question ${i + 1} has no option ${answers[i] + 1}.`,
        );
      }
    });
    const right = questions.map((q, i) => answers[i] === q.answer);
    const score = right.filter(Boolean).length;
    const passed = score === total;
    await this.prisma.quizAttempt.create({
      data: { userId, lessonId, score, total, passed },
    });
    if (passed) {
      await this.prisma.lessonProgress.upsert({
        where: { userId_lessonId: { userId, lessonId } },
        create: { userId, lessonId },
        update: {},
      });
      await this.rewards.earn(userId, lessonId);
    }
    void this.achievements.evaluate(userId).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`achievement eval after quiz failed: ${msg}`);
    });
    const [completedLessons, bonus] = await Promise.all([
      this.completedIds(userId),
      this.rewards.view(userId, lessonId),
    ]);
    return {
      passed,
      score,
      total,
      results: questions.map((q, i) =>
        passed
          ? { correct: right[i], answer: q.answer, why: q.why }
          : { correct: right[i] },
      ),
      completedLessons,
      bonus,
    };
  }

  private async completedIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.lessonProgress.findMany({
      where: { userId },
      select: { lessonId: true },
      orderBy: { completedAt: 'asc' },
    });
    return rows.map((c) => c.lessonId);
  }

  /**
   * Marks a lesson complete (idempotent) and optionally records the quiz
   * attempt that finished it. Triggers achievement re-evaluation. Returns the
   * refreshed completed-lesson list.
   */
  async completeLesson(
    userId: string,
    lessonId: string,
    score?: number,
    total?: number,
  ): Promise<{ completedLessons: string[] }> {
    if (!(await this.catalog.lesson(lessonId))) {
      throw new BadRequestException(`Unknown lesson "${lessonId}"`);
    }
    if (total != null && score != null && score > total) {
      throw new BadRequestException('score cannot exceed total');
    }

    if (total != null && total > 0) {
      await this.prisma.quizAttempt.create({
        data: {
          userId,
          lessonId,
          score: score ?? 0,
          total,
          passed: (score ?? 0) >= total,
        },
      });
    }

    await this.prisma.lessonProgress.upsert({
      where: { userId_lessonId: { userId, lessonId } },
      create: { userId, lessonId },
      update: {}, // completion is permanent; first completedAt stands
    });

    // Re-evaluate learning achievements without blocking the response.
    void this.achievements.evaluate(userId).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`achievement eval after lesson failed: ${msg}`);
    });

    return { completedLessons: await this.completedIds(userId) };
  }

  /// Aggregate learning stats for the admin panel. Read-only.
  async adminStats(): Promise<{
    completions: number;
    learners: number;
    quizAttempts: number;
    quizPassRate: number;
    totalLessons: number;
  }> {
    const [completions, learners, quizAttempts, quizPasses, totalLessons] =
      await Promise.all([
        this.prisma.lessonProgress.count(),
        this.prisma.lessonProgress
          .findMany({ distinct: ['userId'], select: { userId: true } })
          .then((r) => r.length),
        this.prisma.quizAttempt.count({ where: { total: { gt: 0 } } }),
        this.prisma.quizAttempt.count({
          where: { passed: true, total: { gt: 0 } },
        }),
        this.catalog.totalLessons(),
      ]);
    return {
      completions,
      learners,
      quizAttempts,
      quizPassRate: quizAttempts === 0 ? 0 : quizPasses / quizAttempts,
      totalLessons,
    };
  }
}
