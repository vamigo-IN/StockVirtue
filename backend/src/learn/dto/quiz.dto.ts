import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

/// Body for POST /learn/lessons/:lessonId/quiz: the chosen option per
/// question, in order (0-based).
export class SubmitQuizDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(9, { each: true })
  answers!: number[];
}

/// Body for POST /learn/lessons/:lessonId/bonus/claim.
export class ClaimBonusDto {
  /// The ticket of the rewarded ad the app showed.
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{32}$/)
  ticket?: string;

  /// No ad could be shown (claims only if the admin allows that).
  @IsOptional()
  @IsBoolean()
  noAd?: boolean;
}

/// Body for POST /learn/bonus-quizzes/:id/attempts/:attemptId: the chosen
/// option per question, in order (0-based; -1 for one left unanswered).
export class SubmitBonusTryDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsInt({ each: true })
  @Min(-1, { each: true })
  @Max(9, { each: true })
  answers!: number[];
}
