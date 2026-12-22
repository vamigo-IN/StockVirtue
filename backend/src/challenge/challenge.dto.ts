import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

/// Body for POST /challenge/daily/answer.
export class AnswerDailyDto {
  /// The question's trading day, "2026-12-21": an app left open past the
  /// lock can't answer the next day's question by mistake.
  @Matches(/^20\d{2}-\d{2}-\d{2}$/)
  day!: string;

  /// The chosen answer, 0-based.
  @IsInt()
  @Min(0)
  @Max(3)
  pick!: number;
}

/// Body for PATCH /challenge/notifications and /challenge/daily/notifications.
export class ChallengeNotifyDto {
  @IsBoolean()
  on!: boolean;
}

/// Body for POST /challenge/bonus/claim.
export class ClaimChallengeBonusDto {
  /// The ticket of the rewarded ad the app showed.
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{32}$/)
  ticket?: string;

  /// No ad could be shown (redeems only if the admin allows that).
  @IsOptional()
  @IsBoolean()
  noAd?: boolean;
}
