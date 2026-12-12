import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { GOOGLE_DAILY_QUOTA } from './search-console-config';

/** PUT staff/search-console: only the fields sent change. */
export class SearchConsoleSetupDto {
  /** The version the form was loaded at (0: nothing saved yet). */
  @IsInt()
  @Min(0)
  version!: number;

  /** "sc-domain:stockvirtue.com" or "https://stockvirtue.com/"; blank clears it. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  property?: string;

  /** The service account's JSON key file, pasted whole; blank keeps the saved key. */
  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  key?: string;

  /** Forget the saved key (when no new one is sent). */
  @IsOptional()
  @IsBoolean()
  removeKey?: boolean;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(GOOGLE_DAILY_QUOTA)
  dailyLimit?: number;
}
