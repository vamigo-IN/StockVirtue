import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AppConfig } from '../config/configuration';
import { CurrentStaff, StaffOnly } from '../staff/staff-auth.guard';
import { clientInfo, StaffPrincipal } from '../staff/staff-request';
import { SocialAccountsService } from './social-accounts.service';
import { SocialConnectService } from './social-connect.service';
import { SocialPostsService } from './social-posts.service';
import { SocialSetupService } from './social-setup.service';
import {
  AccountUpdateDto,
  ConnectCallbackDto,
  ConnectFinishDto,
  ConnectNetworkParam,
  ShareNowDto,
  ShareOnPublishDto,
  SocialPostsQueryDto,
  SocialSetupDto,
  TelegramConnectDto,
} from './social.dto';

/**
 * Social media in the portal (Website › Social media). Seeing the accounts
 * and the post log, sharing and retrying need social.share; connecting
 * accounts, their developer apps and what they post need social.manage.
 */
@Controller({ path: 'staff/social', version: '1' })
export class SocialController {
  constructor(
    private readonly setup: SocialSetupService,
    private readonly accounts: SocialAccountsService,
    private readonly connector: SocialConnectService,
    private readonly posts: SocialPostsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('social.share')
  @Get('accounts')
  async list() {
    const [accounts, setup] = await Promise.all([
      this.accounts.list(),
      this.setup.view(),
    ]);
    // Which networks can be connected (their app is set up): no ids or secrets.
    return {
      accounts,
      ready: {
        x: setup.apps.x.ready,
        facebook: setup.apps.meta.ready,
        instagram: setup.apps.meta.ready && setup.apps.meta.instagram,
        linkedin: setup.apps.linkedin.ready,
        threads: setup.apps.threads.ready,
        telegram: true,
      },
    };
  }

  @StaffOnly('social.share')
  @Get('posts')
  log(@Query() q: SocialPostsQueryDto) {
    return this.posts.log(q);
  }

  @StaffOnly('social.share')
  @Post('posts/:id/retry')
  @HttpCode(200)
  retry(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.posts.retry(actor, id, this.client(req));
  }

  @StaffOnly('social.manage')
  @Get('setup')
  setupView() {
    return this.setup.view();
  }

  @StaffOnly('social.manage')
  @Put('setup')
  saveSetup(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: SocialSetupDto,
    @Req() req: Request,
  ) {
    return this.setup.save(actor, dto, this.client(req));
  }

  /** The network's sign-in address (the portal sends the browser there). */
  @StaffOnly('social.manage')
  @Post('connect/:network')
  @HttpCode(200)
  start(
    @CurrentStaff() actor: StaffPrincipal,
    @Param() p: ConnectNetworkParam,
  ) {
    return this.connector.start(actor, p.network);
  }

  /** What the network sent the browser back with (/admin/connect/<network>). */
  @StaffOnly('social.manage')
  @Post('connect/:network/callback')
  @HttpCode(200)
  callback(
    @CurrentStaff() actor: StaffPrincipal,
    @Param() p: ConnectNetworkParam,
    @Body() dto: ConnectCallbackDto,
    @Req() req: Request,
  ) {
    return this.connector.callback(actor, p.network, dto, this.client(req));
  }

  @StaffOnly('social.manage')
  @Post('connect-finish')
  @HttpCode(200)
  finish(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: ConnectFinishDto,
    @Req() req: Request,
  ) {
    return this.connector.finish(actor, dto.grant, dto.picks, this.client(req));
  }

  @StaffOnly('social.manage')
  @Post('telegram')
  @HttpCode(200)
  telegram(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: TelegramConnectDto,
    @Req() req: Request,
  ) {
    return this.connector.telegram(actor, dto, this.client(req));
  }

  @StaffOnly('social.manage')
  @Patch('accounts/:id')
  update(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AccountUpdateDto,
    @Req() req: Request,
  ) {
    return this.accounts.update(actor, id, dto, this.client(req));
  }

  @StaffOnly('social.manage')
  @Post('accounts/:id/check')
  @HttpCode(200)
  check(@Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.check(id);
  }

  @StaffOnly('social.manage')
  @Delete('accounts/:id')
  @HttpCode(204)
  async disconnect(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    await this.accounts.disconnect(actor, id, this.client(req));
  }

  private client(req: Request) {
    return clientInfo(req, this.config.get('site', { infer: true }).adminKey);
  }
}

/** A story's social media card in the editor. */
@Controller({ path: 'staff/articles', version: '1' })
export class ArticleSocialController {
  constructor(
    private readonly posts: SocialPostsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('news.read')
  @Get(':id/social')
  view(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.posts.storyView(actor, id);
  }

  /** "Share on social media when published". */
  @StaffOnly('social.share')
  @Put(':id/social')
  setShareOnPublish(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShareOnPublishDto,
    @Req() req: Request,
  ) {
    return this.posts.setShareOnPublish(
      actor,
      id,
      dto.shareOnPublish,
      clientInfo(req, this.config.get('site', { infer: true }).adminKey),
    );
  }

  /** "Share now" for a live story. */
  @StaffOnly('social.share')
  @Post(':id/social')
  @HttpCode(200)
  shareNow(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShareNowDto,
    @Req() req: Request,
  ) {
    return this.posts.shareNow(
      actor,
      id,
      dto.accountIds,
      clientInfo(req, this.config.get('site', { infer: true }).adminKey),
    );
  }
}
