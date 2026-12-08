import { Module } from '@nestjs/common';
import { AdmobKeysService } from './admob-ssv';
import { AppAdsController } from './app-ads.controller';
import { AppAdsService } from './app-ads.service';
import { RewardedTicketsService } from './rewarded-tickets.service';

/**
 * AdMob in the app: the ad settings the admin console edits, the app's read
 * of them, and rewarded-ad tickets with AdMob's server-side verification.
 * Rewards register their payout with RewardedTicketsService (the Academy's
 * lesson bonus does, in LearnModule), so this module depends on none of them.
 */
@Module({
  controllers: [AppAdsController],
  providers: [AppAdsService, AdmobKeysService, RewardedTicketsService],
  exports: [AppAdsService, RewardedTicketsService],
})
export class AppAdsModule {}
