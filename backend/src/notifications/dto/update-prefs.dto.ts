import { IsBoolean, IsOptional } from 'class-validator';

/**
 * The channels of the daily trade summary (after the market closes, 16:00
 * IST, on days you traded) and of the weekly report card (on the weekend
 * after a week in which you closed a trade). Send those that change; at
 * least one. Apps up to 1.4.x send only `tradeEmails`.
 */
export class UpdatePrefsDto {
  /** By email. */
  @IsOptional()
  @IsBoolean()
  tradeEmails?: boolean;

  /** By email, under the account field's name (same as `tradeEmails`). */
  @IsOptional()
  @IsBoolean()
  tradeEmailsOptIn?: boolean;

  /** In the app: a notification in the inbox, with a push. */
  @IsOptional()
  @IsBoolean()
  tradeSummaryInApp?: boolean;

  /** The weekly report card, in the app and with a push. */
  @IsOptional()
  @IsBoolean()
  weeklyReportInApp?: boolean;

  /** The weekly report card, by email. */
  @IsOptional()
  @IsBoolean()
  weeklyReportEmail?: boolean;
}
