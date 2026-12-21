import { ChallengeChoice } from '@prisma/client';
import { IsBoolean, IsIn, Matches } from 'class-validator';

/// Body for POST /challenge/answer.
export class AnswerChallengeDto {
  /// The question's trading day, "2026-12-21": an app left open past the
  /// lock can't answer the next day's question by mistake.
  @Matches(/^20\d{2}-\d{2}-\d{2}$/)
  day!: string;

  @IsIn(Object.values(ChallengeChoice))
  choice!: ChallengeChoice;
}

/// Body for PATCH /challenge/notifications.
export class ChallengeNotifyDto {
  @IsBoolean()
  on!: boolean;
}
