import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { SLUG_RE } from '../slug';
import { MAX_KEY_POINT_LENGTH, MAX_KEY_POINTS } from './live-rules';

export const LIVE_LIST_STATUSES = [
  'all',
  'DRAFT',
  'SCHEDULED',
  'LIVE',
  'ENDED',
] as const;

export class LiveListQueryDto {
  @IsOptional()
  @IsIn(LIVE_LIST_STATUSES)
  status?: (typeof LIVE_LIST_STATUSES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;
}

export class CreateLiveBlogDto {
  @IsString()
  @MinLength(3, {
    message: 'Give the live blog a headline of at least 3 characters.',
  })
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;
}

class LiveTopicsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  categoryIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsUUID('all', { each: true })
  tagIds?: string[];
}

class LiveSeoDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsString() @MaxLength(320) description?: string;
  @IsOptional() @IsBoolean() noIndex?: boolean;
}

/**
 * A live blog's settings. Headline, summary and key points may be changed
 * by anyone who posts updates (live.update); everything else needs
 * live.manage, and Featured and the notification also news.feature.
 */
export class UpdateLiveBlogDto {
  @IsOptional()
  @IsString()
  @MinLength(3, {
    message: 'Give the live blog a headline of at least 3 characters.',
  })
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(600)
  summary?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_KEY_POINTS)
  @IsString({ each: true })
  @MaxLength(MAX_KEY_POINT_LENGTH, { each: true })
  keyPoints?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(90)
  @Matches(SLUG_RE, {
    message:
      'Use lowercase letters, numbers and single hyphens in the address.',
  })
  slug?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => LiveTopicsDto)
  topics?: LiveTopicsDto;

  @IsOptional()
  @IsUUID()
  authorId?: string | null;

  @IsOptional()
  @IsUUID()
  featuredImageId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  featuredImageAlt?: string;

  /** Coverage start (planning; a scheduled blog goes live then). */
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  /** Coverage end; null = until someone ends it. */
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyOnLive?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => LiveSeoDto)
  seo?: LiveSeoDto;
}

export class GoLiveDto {
  /** Coverage end; null or absent keeps the one set (if any). */
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;
}

export class ScheduleLiveDto {
  @IsISO8601()
  startsAt!: string;

  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;
}

export class ResumeLiveDto {
  /** The new end; null = until someone ends it. */
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;
}

export class LiveNotifyDto {
  /** The update to announce; absent = the headline. */
  @IsOptional()
  @IsUUID()
  updateId?: string;
}

export class LiveUpdatesQueryDto {
  /** Older than this update (the desk's "load more"). */
  @IsOptional()
  @IsUUID()
  before?: string;
}

export class CreateLiveUpdateDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  /** TipTap JSON; validated against the stories' content allowlist. */
  @IsObject()
  content!: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  /** Also send it to app readers as a notification (live.manage + news.feature). */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

export class UpdateLiveUpdateDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;
}
