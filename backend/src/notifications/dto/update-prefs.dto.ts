import { IsBoolean, IsOptional } from 'class-validator';

/**
 * The daily trade summary's two channels: one summary after the market
 * closes (16:00 IST) on days you traded, with every trade and its P&L. Send
 * either or both; at least one. Apps up to 1.4.x send only `tradeEmails`.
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
}
