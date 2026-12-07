import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CalendarEntryKind,
  MARKET_SEGMENTS,
  MarketSegment,
} from '../common/market-calendar';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const ENTRY_KINDS: readonly CalendarEntryKind[] = [
  'SPECIAL_SESSION',
  'HOLIDAY',
  'TRADING_DAY',
];

export class CalendarQueryDto {
  /** How far ahead, in months (default 3). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  months?: number;
}

/** A special session or an override, as the portal sends it (times in IST). */
export class CalendarEntryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Give the date as YYYY-MM-DD.' })
  date!: string;

  @IsIn(ENTRY_KINDS)
  kind!: CalendarEntryKind;

  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one market.' })
  @ArrayMaxSize(MARKET_SEGMENTS.length)
  @IsIn(MARKET_SEGMENTS, { each: true })
  segments!: MarketSegment[];

  @IsString()
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(280)
  note?: string | null;

  /** "14:20" (IST); leave both times out for "timings to be announced". */
  @IsOptional()
  @Matches(HHMM, { message: 'Give the opening time as HH:MM (24-hour, IST).' })
  opensAt?: string | null;

  @IsOptional()
  @Matches(HHMM, { message: 'Give the closing time as HH:MM (24-hour, IST).' })
  closesAt?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  source?: string | null;

  @IsOptional()
  @MaxLength(500)
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  sourceUrl?: string | null;
}

/**
 * NSE's holiday list as the owner saved it from NSE's site (the JSON its
 * holiday link opens), for when NSE refuses the server's own request. The
 * service checks it with the same parser as a fetched list.
 */
export class HolidayListImportDto {
  @IsObject()
  list!: Record<string, unknown>;
}
