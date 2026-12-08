import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { User } from '@prisma/client';
import { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AcademyCatalogService } from './academy-catalog.service';
import { BonusQuizzesService } from './bonus-quizzes.service';
import { CompleteLessonDto } from './dto/complete-lesson.dto';
import {
  ClaimBonusDto,
  SubmitBonusTryDto,
  SubmitQuizDto,
} from './dto/quiz.dto';
import { LearnService } from './learn.service';
import { LearningRewardsService } from './learning-rewards.service';

@Controller('learn')
@UseGuards(JwtAuthGuard)
export class LearnController {
  constructor(
    private readonly learn: LearnService,
    private readonly rewards: LearningRewardsService,
    private readonly catalog: AcademyCatalogService,
    private readonly quizzes: BonusQuizzesService,
  ) {}

  /// Every published module and lesson, in order, as the admin console
  /// left them (each lesson's quiz stays here: the app gets its size).
  @Get('catalog')
  lessons() {
    return this.catalog.catalog();
  }

  /// The caller's lesson completions + best quiz scores.
  @Get('progress')
  progress(@CurrentUser() user: User) {
    return this.learn.getProgress(user.id);
  }

  /// Mark a lesson finished (optionally recording the end-of-lesson quiz).
  /// Apps before 1.5 grade their own quiz and call this; it pays no bonus.
  @Post('lessons/:lessonId/complete')
  complete(
    @CurrentUser() user: User,
    @Param('lessonId') lessonId: string,
    @Body() dto: CompleteLessonDto,
  ) {
    return this.learn.completeLesson(user.id, lessonId, dto.score, dto.total);
  }

  /// The lesson's quick quiz (no answers) and its bonus.
  @Get('lessons/:lessonId/quiz')
  quiz(@CurrentUser() user: User, @Param('lessonId') lessonId: string) {
    return this.learn.getQuiz(user.id, lessonId);
  }

  /// Grade an attempt; a pass completes the lesson and earns the bonus.
  @Post('lessons/:lessonId/quiz')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  submit(
    @CurrentUser() user: User,
    @Param('lessonId') lessonId: string,
    @Body() dto: SubmitQuizDto,
  ) {
    return this.learn.submitQuiz(user.id, lessonId, dto.answers);
  }

  /// A ticket for the rewarded ad that claims the lesson's bonus.
  @Post('lessons/:lessonId/bonus/ticket')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  ticket(@CurrentUser() user: User, @Param('lessonId') lessonId: string) {
    return this.rewards.ticket(user.id, lessonId);
  }

  /// Claim the bonus: 200 when paid, 202 while AdMob's confirmation is on
  /// its way (server-side verification) — ask again in a moment.
  @Post('lessons/:lessonId/bonus/claim')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async claim(
    @CurrentUser() user: User,
    @Param('lessonId') lessonId: string,
    @Body() dto: ClaimBonusDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const out = await this.rewards.claim(user.id, lessonId, dto);
    res.status(out.state === 'pending' ? HttpStatus.ACCEPTED : HttpStatus.OK);
    return out;
  }

  // ─── Bonus quizzes ───────────────────────────────────────────────

  /// Live and upcoming bonus quizzes, then those that ended this week.
  @Get('bonus-quizzes')
  bonusQuizzes(@CurrentUser() user: User) {
    return this.quizzes.list(user.id);
  }

  /// One quiz: the caller's standing, the leaders and, once it's over, the
  /// caller's best try with the answers.
  @Get('bonus-quizzes/:id')
  bonusQuiz(@CurrentUser() user: User, @Param('id') id: string) {
    return this.quizzes.detail(user.id, id);
  }

  /// Starts a try (or returns the one still running): its questions, no
  /// answers, and when it runs out.
  @Post('bonus-quizzes/:id/start')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  startTry(@CurrentUser() user: User, @Param('id') id: string) {
    return this.quizzes.start(user.id, id);
  }

  /// Hands in a try's answers.
  @Post('bonus-quizzes/:id/attempts/:attemptId')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  submitTry(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Param('attemptId') attemptId: string,
    @Body() dto: SubmitBonusTryDto,
  ) {
    return this.quizzes.submit(user.id, id, attemptId, dto.answers);
  }

  /// A ticket for the rewarded ad that claims the reward for passing.
  @Post('bonus-quizzes/:id/reward/ticket')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  quizTicket(@CurrentUser() user: User, @Param('id') id: string) {
    return this.quizzes.rewardTicket(user.id, id);
  }

  /// Claims the reward for passing: 200 when paid, 202 while AdMob's
  /// confirmation is on its way.
  @Post('bonus-quizzes/:id/reward/claim')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async quizClaim(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() dto: ClaimBonusDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const out = await this.quizzes.rewardClaim(user.id, id, dto);
    res.status(out.state === 'pending' ? HttpStatus.ACCEPTED : HttpStatus.OK);
    return out;
  }
}
