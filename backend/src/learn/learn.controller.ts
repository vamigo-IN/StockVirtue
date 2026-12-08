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
import { CompleteLessonDto } from './dto/complete-lesson.dto';
import { ClaimBonusDto, SubmitQuizDto } from './dto/quiz.dto';
import { LearnService } from './learn.service';
import { LearningRewardsService } from './learning-rewards.service';

@Controller('learn')
@UseGuards(JwtAuthGuard)
export class LearnController {
  constructor(
    private readonly learn: LearnService,
    private readonly rewards: LearningRewardsService,
  ) {}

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
}
