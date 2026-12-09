import { Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const ORG_TYPES = [
  'college',
  'club',
  'company',
  'community',
  'other',
] as const;

export const ORG_TYPE_LABELS: Record<(typeof ORG_TYPES)[number], string> = {
  college: 'College or university',
  club: 'Student club or society',
  company: 'Company',
  community: 'Trading community',
  other: 'Other',
};

const CODE = /^\d{6}$/;
const CODE_MESSAGE = 'Enter the 6-digit code from the email.';

export class OrganizerEmailDto {
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(160)
  email!: string;
}

/** The application form at stockvirtue.com/organizer/apply. */
export class OrganizerApplyDto extends OrganizerEmailDto {
  @Matches(CODE, { message: CODE_MESSAGE })
  code!: string;

  @IsString()
  @MinLength(2, { message: 'Enter your organization’s name.' })
  @MaxLength(120)
  orgName!: string;

  @IsIn(ORG_TYPES, { message: 'Choose what kind of organization it is.' })
  orgType!: (typeof ORG_TYPES)[number];

  @IsString()
  @MinLength(2, { message: 'Enter the contact person’s name.' })
  @MaxLength(80)
  contactName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  contactRole?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[+\d][\d\s-]{6,19}$/, {
    message: 'Enter a phone number with digits only (and + for the country).',
  })
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(/^(https?:\/\/)?[^\s/$.?#].[^\s]*$/i, {
    message: 'Enter the website’s address, e.g. https://example.edu.',
  })
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(1_000_000)
  expectedParticipants?: number;

  @IsString()
  @MinLength(20, {
    message: 'Tell us in a sentence or two what you plan to host.',
  })
  @MaxLength(2000)
  about!: string;

  @Equals(true, {
    message: 'Confirm you accept the organizer terms to apply.',
  })
  @IsBoolean()
  agree!: boolean;
}

export class OrganizerLoginDto extends OrganizerEmailDto {
  @IsString()
  @IsNotEmpty({ message: 'Enter your password.' })
  @MaxLength(200)
  password!: string;
}

export class OrganizerVerifyDto {
  @IsUUID()
  challengeId!: string;

  @Matches(CODE, { message: CODE_MESSAGE })
  code!: string;
}

export class OrganizerResendDto {
  @IsUUID()
  challengeId!: string;
}

export class OrganizerTokenDto {
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token!: string;
}

export class OrganizerSetPasswordDto extends OrganizerTokenDto {
  // The same rule as the app's and the newsroom's passwords.
  @IsString()
  @MinLength(10, { message: 'Use at least 10 characters for your password.' })
  @MaxLength(128)
  password!: string;
}
