import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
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
import {
  ADS_WITHOUT_CONSENT,
  type AdsWithoutConsent,
  HOME_PAGES,
  type HomePage,
  PAGE_LINK,
} from './site-config';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/// Site verification tokens as Google, Bing and Yandex hand them out.
const TOKEN = /^[A-Za-z0-9_\-.:=+/]{0,120}$/;

export class SocialDto {
  @IsOptional() @IsString() @MaxLength(300) twitter?: string;
  @IsOptional() @IsString() @MaxLength(300) instagram?: string;
  @IsOptional() @IsString() @MaxLength(300) linkedin?: string;
  @IsOptional() @IsString() @MaxLength(300) youtube?: string;
  @IsOptional() @IsString() @MaxLength(300) facebook?: string;
}

export class UpdateSiteSettingsDto {
  @IsOptional() @IsString() @MaxLength(200) siteTitle?: string;
  @IsOptional() @IsString() @MaxLength(500) siteDescription?: string;
  @IsOptional() @IsString() @MaxLength(200) contactEmail?: string;
  @IsOptional() @IsString() @MaxLength(500) playStoreUrl?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SocialDto)
  social?: SocialDto;

  // Raw HTML injection blocks — generous caps for GTM/analytics snippets.
  @IsOptional() @IsString() @MaxLength(50_000) headCode?: string;
  @IsOptional() @IsString() @MaxLength(50_000) bodyStartCode?: string;
  @IsOptional() @IsString() @MaxLength(50_000) bodyEndCode?: string;
}

// ── Website config (site-config.ts), one group per save ─────────────────

export class BrandingDto {
  @IsOptional() @IsUUID() logoMediaId?: string | null;
  @IsOptional() @IsUUID() faviconMediaId?: string | null;
  @IsOptional() @IsUUID() shareImageMediaId?: string | null;

  @Transform(trim)
  @Matches(/^$|^#[0-9a-fA-F]{6}$/, { message: 'Pick a colour like #16a34a.' })
  themeColor!: string;
}

export class SearchSettingsDto {
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  @Matches(/^$|^[^<>]*%s[^<>]*$/, {
    message: 'Put %s in the title format where each page’s own title goes.',
  })
  titleTemplate!: string;

  @Transform(trim)
  @IsString()
  @MaxLength(500)
  @Matches(/^[^<>]*$/, {
    message: 'Keywords are plain words, comma-separated.',
  })
  keywords!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^$|^@?[A-Za-z0-9_]{1,15}$/, {
    message: 'Enter an X (Twitter) handle like @stockvirtue.',
  })
  twitterHandle!: string;

  @Transform(trim)
  @IsString()
  @Matches(TOKEN, {
    message: 'Paste only the content value of the Google tag.',
  })
  googleVerification!: string;

  @Transform(trim)
  @IsString()
  @Matches(TOKEN, { message: 'Paste only the content value of the Bing tag.' })
  bingVerification!: string;

  @Transform(trim)
  @IsString()
  @Matches(TOKEN, {
    message: 'Paste only the content value of the Yandex tag.',
  })
  yandexVerification!: string;

  @IsBoolean() noindex!: boolean;
  @IsBoolean() blockAiCrawlers!: boolean;

  @IsString() @MaxLength(5000) robotsExtra!: string;

  @IsBoolean() sitemapCategories!: boolean;
  @IsBoolean() sitemapTags!: boolean;
  @IsBoolean() sitemapAuthors!: boolean;
  @IsBoolean() googleNewsSitemap!: boolean;

  @IsBoolean() llmsEnabled!: boolean;
  @Transform(trim) @IsString() @MaxLength(2000) llmsSummary!: string;
  @IsInt() @Min(5) @Max(200) llmsArticles!: number;

  @IsBoolean() indexNowEnabled!: boolean;

  @Transform(trim)
  @IsString()
  @Matches(/^$|^[a-f0-9]{32}$/, {
    message:
      'An IndexNow API key is a 32-character hex string. Get one from https://www.bing.com/indexnow/getstarted.',
  })
  indexNowApiKey!: string;

  @IsOptional() @IsBoolean() websubEnabled?: boolean;
}

export class AnalyticsDto {
  @Transform(trim)
  @IsString()
  @Matches(/^$|^G-[A-Z0-9]{4,15}$/, {
    message: 'A Google Analytics 4 measurement ID looks like G-XXXXXXXXXX.',
  })
  ga4Id!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^$|^GTM-[A-Z0-9]{4,12}$/, {
    message: 'A Tag Manager container ID looks like GTM-XXXXXXX.',
  })
  gtmId!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^$|^\d{6,20}$/, { message: 'A Meta Pixel ID is digits only.' })
  metaPixelId!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^$|^[a-z0-9]{6,20}$/, {
    message: 'A Clarity project ID is lowercase letters and digits.',
  })
  clarityId!: string;
}

export class AdsDto {
  @Transform(trim)
  @IsString()
  @Matches(/^$|^ca-pub-\d{10,20}$/, {
    message: 'An AdSense publisher ID looks like ca-pub-1234567890123456.',
  })
  adsenseClient!: string;

  @IsBoolean() autoAds!: boolean;

  @IsString() @MaxLength(10_000) adsTxt!: string;

  /** Older portals don't send it; the saved names then stay. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  @Matches(/^[\p{L}\p{N} .,&'()+-]*$/u, {
    message: 'Name the ad networks with letters, numbers and commas, e.g. "Media.net, Adsterra".',
  })
  otherNetworks?: string;

  /** Older portals don't send it; the saved choice then stays. */
  @IsOptional()
  @IsIn(ADS_WITHOUT_CONSENT)
  withoutConsent?: AdsWithoutConsent;

  /** The home page: the news front (takes ads) or the app's page. Older portals don't send it. */
  @IsOptional()
  @IsIn(HOME_PAGES)
  homePage?: HomePage;
}

export class PrivacyContactDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(160) legalName!: string;
  @Transform(trim) @IsString() @MaxLength(500) postalAddress!: string;
  @Transform(trim) @IsString() @MaxLength(120) officerName!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^$|^[^\s@]+@[^\s@]+\.[^\s@]+$/, {
    message: 'Enter a valid email address for the grievance officer.',
  })
  @MaxLength(160)
  officerEmail!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^$|^[+0-9 ()-]{6,20}$/, {
    message: 'Enter a valid phone number for the grievance officer.',
  })
  officerPhone!: string;

  /** The law allows at most 90 days. */
  @IsInt() @Min(1) @Max(90) responseDays!: number;
}

const pageLink = (label: string) =>
  applyDecorators(
    Transform(trim),
    IsString(),
    MaxLength(300),
    Matches(new RegExp(`^$|${PAGE_LINK.source}`, PAGE_LINK.flags), {
      message: `${label}: enter a page of this site such as /editorial-policy, or a full https:// address.`,
    }),
  );

/** The Publisher tab: policy pages, founding date and other profiles. */
export class PublisherDto {
  @pageLink('Editorial policy') editorialPolicy!: string;
  @pageLink('Corrections policy') correctionsPolicy!: string;
  @pageLink('Ethics policy') ethicsPolicy!: string;
  @pageLink('Fact-checking policy') factCheckingPolicy!: string;
  @pageLink('Ownership and funding') ownershipPage!: string;
  @pageLink('Team page') teamPage!: string;
  @pageLink('Feedback page') feedbackPage!: string;

  /** Checked in full (a real date, not in the future) by SiteService. */
  @Transform(trim) @IsString() @MaxLength(10) foundingDate!: string;

  /** One https:// address per line; checked line by line by SiteService. */
  @IsString() @MaxLength(4000) otherProfiles!: string;
}

export class ContactDto {
  @IsString() @IsNotEmpty() @MaxLength(120) name!: string;
  @IsEmail() @MaxLength(160) email!: string;
  @IsOptional() @IsString() @MaxLength(160) subject?: string;
  @IsString() @IsNotEmpty() @MaxLength(5000) message!: string;
}
