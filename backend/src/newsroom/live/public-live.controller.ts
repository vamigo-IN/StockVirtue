import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SLUG_RE } from '../slug';
import { PublicLiveService } from './public-live.service';

/// Like the news API: browsers and apps may reuse an answer briefly; the
/// website refreshes its own pages on every change.
const CACHE_HEADER = 'public, max-age=15, stale-while-revalidate=30';
/// The "has it changed?" check open pages make every half minute.
const REVISION_CACHE_HEADER = 'public, max-age=10';

class PublicLiveListQueryDto {
  @IsOptional()
  @IsIn(['live', 'all'])
  status?: 'live' | 'all';

  @IsOptional()
  @IsString()
  @MaxLength(90)
  @Matches(SLUG_RE)
  category?: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  featured?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  limit?: number;
}

class PublicLiveQueryDto {
  @IsOptional()
  @IsIn(['web', 'app'])
  format?: 'web' | 'app';

  /** The oldest update the reader has: the next page is older than it. */
  @IsOptional()
  @IsUUID()
  before?: string;
}

function checkSlug(slug: string) {
  if (slug.length > 90 || !SLUG_RE.test(slug)) {
    throw new NotFoundException('Live blog not found.');
  }
}

/**
 * Public live blogs (/api/v1/news/live) for the website and the app. No
 * sign-in; cached in Redis rather than throttled, like the news API.
 * Registered before the news API's /news/:slug, which would take "live".
 */
@SkipThrottle()
@Controller({ path: 'news/live', version: '1' })
export class PublicLiveController {
  constructor(private readonly live: PublicLiveService) {}

  @Get()
  @Header('Cache-Control', CACHE_HEADER)
  list(@Query() q: PublicLiveListQueryDto) {
    return this.live.list(q);
  }

  @Get('sitemap')
  @Header('Cache-Control', CACHE_HEADER)
  sitemap() {
    return this.live.sitemap();
  }

  @Get(':slug/revision')
  @Header('Cache-Control', REVISION_CACHE_HEADER)
  revision(@Param('slug') slug: string) {
    checkSlug(slug);
    return this.live.revision(slug);
  }

  /** `?format=app` returns each post's document for the app's reader. */
  @Get(':slug')
  @Header('Cache-Control', CACHE_HEADER)
  blog(@Param('slug') slug: string, @Query() q: PublicLiveQueryDto) {
    checkSlug(slug);
    return this.live.blog(slug, q.format ?? 'web', q.before);
  }
}
