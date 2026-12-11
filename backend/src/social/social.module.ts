import { Module } from '@nestjs/common';
import { SecretBoxService } from '../common/secret-box';
import { StaffModule } from '../staff/staff.module';
import { SocialClients } from './networks/clients';
import { SocialAccountsService } from './social-accounts.service';
import { SocialConnectService } from './social-connect.service';
import { SocialPostsService } from './social-posts.service';
import { SocialSetupService } from './social-setup.service';
import { ArticleSocialController, SocialController } from './social.controller';

/**
 * Social media in the API: the portal's routes for connecting accounts,
 * their settings, "Share now" and the post log. The posting itself runs in
 * the worker (SocialProcessor in worker/worker.module.ts), which needs the
 * same services and nothing from the trading side.
 */
@Module({
  imports: [StaffModule],
  controllers: [SocialController, ArticleSocialController],
  providers: [
    SecretBoxService,
    SocialClients,
    SocialSetupService,
    SocialAccountsService,
    SocialConnectService,
    SocialPostsService,
  ],
})
export class SocialModule {}
