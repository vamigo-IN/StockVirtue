import { IsBoolean } from 'class-validator';

/**
 * Badge unlock emails, on or off. Off unless the person turns them on (owner,
 * 14 Dec 2026); every unlock still gets its notification in the app.
 */
export class AchievementPrefsDto {
  @IsBoolean()
  achievementEmails!: boolean;
}
