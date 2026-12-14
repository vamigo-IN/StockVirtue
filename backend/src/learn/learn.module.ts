import { Module } from '@nestjs/common';
import { AchievementsModule } from '../achievements/achievements.module';
import { AppAdsModule } from '../app-ads/app-ads.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AcademyContentModule } from './academy-content.module';
import { AcademyPublicController } from './academy-public.controller';
import { BonusQuizzesService } from './bonus-quizzes.service';
import { LearnController } from './learn.controller';
import { LearnService } from './learn.service';
import { LearningRewardsService } from './learning-rewards.service';

@Module({
  // AppAdsModule: the bonus settings, and rewarded-ad tickets that pay it.
  // AcademyContentModule: the lessons (admin console, database).
  // NotificationsModule: telling bonus quiz winners.
  imports: [
    AchievementsModule,
    AppAdsModule,
    AcademyContentModule,
    NotificationsModule,
  ],
  // AcademyPublicController: the lessons on the website (no sign-in).
  controllers: [LearnController, AcademyPublicController],
  providers: [LearnService, LearningRewardsService, BonusQuizzesService],
  exports: [
    LearnService,
    LearningRewardsService,
    BonusQuizzesService,
    AcademyContentModule,
  ],
})
export class LearnModule {}
