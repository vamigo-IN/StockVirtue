import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AchievementsModule } from '../achievements/achievements.module';
import { AppAdsModule } from '../app-ads/app-ads.module';
import { MarketModule } from '../market/market.module';
import { QueueModule, QUEUES } from '../queue/queue.module';
import { ChallengeSettlerService } from './challenge-settler.service';
import { ChallengeController } from './challenge.controller';
import { ChallengeService } from './challenge.service';

/**
 * The daily challenge: a question a trading day from the admin's bank, with
 * a bonus for a right answer redeemed after a rewarded ad. (API only. The
 * worker loads ChallengePushService and its processor for the last call and
 * the results.)
 */
@Module({
  imports: [
    AchievementsModule,
    // The rewarded-ad settings, and the tickets that redeem the bonus.
    AppAdsModule,
    MarketModule,
    QueueModule,
    BullModule.registerQueue({ name: QUEUES.challenge }),
  ],
  controllers: [ChallengeController],
  providers: [ChallengeService, ChallengeSettlerService],
  exports: [ChallengeService, ChallengeSettlerService],
})
export class ChallengeModule {}
