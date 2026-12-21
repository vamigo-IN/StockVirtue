import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AchievementsModule } from '../achievements/achievements.module';
import { MarketModule } from '../market/market.module';
import { QueueModule, QUEUES } from '../queue/queue.module';
import { SmartApiModule } from '../smartapi/smartapi.module';
import { ChallengeSettlerService } from './challenge-settler.service';
import { ChallengeController } from './challenge.controller';
import { ChallengeService } from './challenge.service';

/**
 * The daily challenge: will Nifty 50 close higher or lower? (API only. The
 * worker loads ChallengePushService and its processor for the reminders and
 * results.)
 */
@Module({
  imports: [
    AchievementsModule,
    MarketModule,
    SmartApiModule,
    QueueModule,
    BullModule.registerQueue({ name: QUEUES.challenge }),
  ],
  controllers: [ChallengeController],
  providers: [ChallengeService, ChallengeSettlerService],
  exports: [ChallengeService, ChallengeSettlerService],
})
export class ChallengeModule {}
