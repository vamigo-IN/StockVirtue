import { Module } from '@nestjs/common';
import { AchievementsModule } from '../achievements/achievements.module';
import { AppAdsModule } from '../app-ads/app-ads.module';
import { LearnController } from './learn.controller';
import { LearnService } from './learn.service';
import { LearningRewardsService } from './learning-rewards.service';

@Module({
  // AppAdsModule: the bonus settings, and rewarded-ad tickets that pay it.
  imports: [AchievementsModule, AppAdsModule],
  controllers: [LearnController],
  providers: [LearnService, LearningRewardsService],
  exports: [LearnService, LearningRewardsService],
})
export class LearnModule {}
