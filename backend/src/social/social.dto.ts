import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { SocialNetwork, SocialPostStatus } from '@prisma/client';
import { CONNECT_SLUGS, STORY_CHOICES } from './social-config';
import type { ConnectSlug, StoryChoice } from './social-config';

/** A developer app as typed in the portal: a blank id removes it, a blank secret keeps the saved one. */
export class SocialAppDto {
  @IsString()
  @MaxLength(200)
  id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  secret?: string;
}

export class MetaAppDto extends SocialAppDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  configId?: string;

  @IsOptional()
  @IsBoolean()
  instagram?: boolean;
}

export class LinkedInAppDto extends SocialAppDto {
  @IsOptional()
  @IsBoolean()
  organizations?: boolean;
}

/** PUT staff/social/setup: only the apps sent change. */
export class SocialSetupDto {
  /** The version the form was loaded at (0: nothing saved yet). */
  @IsInt()
  @Min(0)
  version!: number;

  @IsOptional()
  @IsBoolean()
  utm?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => SocialAppDto)
  x?: SocialAppDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => MetaAppDto)
  meta?: MetaAppDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => SocialAppDto)
  threads?: SocialAppDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => LinkedInAppDto)
  linkedin?: LinkedInAppDto;
}

/** POST staff/social/connect/:network/callback: what the network sent back. */
export class ConnectCallbackDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  code?: string;

  @IsString()
  @MaxLength(200)
  state!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  error?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  errorDescription?: string;
}

export class ConnectNetworkParam {
  @IsIn(CONNECT_SLUGS)
  network!: ConnectSlug;
}

/** POST staff/social/connect-finish: the accounts picked from a sign-in. */
export class ConnectFinishDto {
  @IsString()
  @MaxLength(100)
  grant!: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  picks!: string[];
}

/** POST staff/social/telegram: a channel and the bot that posts in it. */
export class TelegramConnectDto {
  @IsString()
  @MaxLength(100)
  botToken!: string;

  @IsString()
  @MaxLength(200)
  channel!: string;
}

export class AccountSettingsDto {
  @IsOptional()
  @IsIn(STORY_CHOICES)
  stories?: StoryChoice;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  hashtags?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  dailyLimit?: number;
}

/** PATCH staff/social/accounts/:id */
export class AccountUpdateDto {
  @IsOptional()
  @IsBoolean()
  autoPost?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => AccountSettingsDto)
  settings?: AccountSettingsDto;
}

/** PUT staff/articles/:id/social */
export class ShareOnPublishDto {
  @IsBoolean()
  shareOnPublish!: boolean;
}

/** POST staff/articles/:id/social: "Share now" to these accounts. */
export class ShareNowDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  accountIds!: string[];
}

/** GET staff/social/posts */
export class SocialPostsQueryDto {
  @IsOptional()
  @IsIn(Object.values(SocialPostStatus))
  status?: SocialPostStatus;

  @IsOptional()
  @IsIn(Object.values(SocialNetwork))
  network?: SocialNetwork;

  @IsOptional()
  @IsUUID()
  accountId?: string;

  /** The last post of the previous page (newest first). */
  @IsOptional()
  @IsUUID()
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
