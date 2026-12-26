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
import { AppConfig } from '../../config/configuration';
import { CurrentStaff, StaffOnly } from '../../staff/staff-auth.guard';
import { clientInfo, StaffPrincipal } from '../../staff/staff-request';
import {
  CreateLiveBlogDto,
  CreateLiveUpdateDto,
  GoLiveDto,
  LiveListQueryDto,
  LiveNotifyDto,
  LiveUpdatesQueryDto,
  ResumeLiveDto,
  ScheduleLiveDto,
  UpdateLiveBlogDto,
  UpdateLiveUpdateDto,
} from './live-blogs.dto';
import { LiveBlogsService } from './live-blogs.service';

/**
 * The portal's live blog desk. Every route needs a staff session; the
 * service checks live.manage (setting up, starting, ending), live.update
 * (posting) and news.feature (Featured, notifications), so a desk member
 * with either live permission can open the desk.
 */
@Controller({ path: 'staff/live-blogs', version: '1' })
export class LiveBlogsController {
  constructor(
    private readonly live: LiveBlogsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly()
  @Get()
  list(@CurrentStaff() actor: StaffPrincipal, @Query() q: LiveListQueryDto) {
    return this.live.list(actor, q);
  }

  @StaffOnly('live.manage')
  @Post()
  create(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: CreateLiveBlogDto,
    @Req() req: Request,
  ) {
    return this.live.create(actor, dto, this.client(req));
  }

  @StaffOnly()
  @Get(':id')
  get(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.live.get(actor, id);
  }

  @StaffOnly()
  @Patch(':id')
  update(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLiveBlogDto,
    @Req() req: Request,
  ) {
    return this.live.update(actor, id, dto, this.client(req));
  }

  @StaffOnly('live.manage')
  @Delete(':id')
  remove(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.live.remove(actor, id, this.client(req));
  }

  @StaffOnly('live.manage')
  @Post(':id/go-live')
  @HttpCode(200)
  goLive(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GoLiveDto,
    @Req() req: Request,
  ) {
    return this.live.goLive(actor, id, dto.endsAt, this.client(req));
  }

  @StaffOnly('live.manage')
  @Post(':id/schedule')
  @HttpCode(200)
  schedule(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ScheduleLiveDto,
    @Req() req: Request,
  ) {
    return this.live.schedule(
      actor,
      id,
      dto.startsAt,
      dto.endsAt,
      this.client(req),
    );
  }

  @StaffOnly('live.manage')
  @Post(':id/unschedule')
  @HttpCode(200)
  unschedule(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.live.unschedule(actor, id, this.client(req));
  }

  @StaffOnly('live.manage')
  @Post(':id/end')
  @HttpCode(200)
  end(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.live.end(actor, id, this.client(req));
  }

  @StaffOnly('live.manage')
  @Post(':id/resume')
  @HttpCode(200)
  resume(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResumeLiveDto,
    @Req() req: Request,
  ) {
    return this.live.resume(actor, id, dto.endsAt, this.client(req));
  }

  @StaffOnly('live.manage')
  @Post(':id/unpublish')
  @HttpCode(200)
  unpublish(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.live.unpublish(actor, id, this.client(req));
  }

  @StaffOnly('live.manage', 'news.feature')
  @Post(':id/notify')
  @HttpCode(200)
  notify(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LiveNotifyDto,
    @Req() req: Request,
  ) {
    return this.live.notifyNow(actor, id, dto.updateId, this.client(req));
  }

  // ── Updates ─────────────────────────────────────────────────────────

  @StaffOnly()
  @Get(':id/updates')
  updates(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: LiveUpdatesQueryDto,
  ) {
    return this.live.updates(actor, id, q.before);
  }

  @StaffOnly('live.update')
  @Post(':id/updates')
  createUpdate(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateLiveUpdateDto,
    @Req() req: Request,
  ) {
    return this.live.createUpdate(actor, id, dto, this.client(req));
  }

  @StaffOnly('live.update')
  @Patch(':id/updates/:updateId')
  editUpdate(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @Body() dto: UpdateLiveUpdateDto,
    @Req() req: Request,
  ) {
    return this.live.editUpdate(actor, id, updateId, dto, this.client(req));
  }

  @StaffOnly('live.update')
  @Delete(':id/updates/:updateId')
  deleteUpdate(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @Req() req: Request,
  ) {
    return this.live.deleteUpdate(actor, id, updateId, this.client(req));
  }

  private client(req: Request) {
    return clientInfo(req, this.config.get('site', { infer: true }).adminKey);
  }
}

/**
 * "Add to live blog" in the story editor: the running live blogs on the
 * story's subject, and adding the story to one or taking it out.
 */
@Controller({ path: 'staff/articles', version: '1' })
export class ArticleLiveBlogsController {
  constructor(
    private readonly live: LiveBlogsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('news.read')
  @Get(':id/live-blogs')
  forArticle(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.live.forArticle(actor, id);
  }

  @StaffOnly('news.read', 'live.update')
  @Put(':id/live-blogs/:blogId')
  add(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('blogId', ParseUUIDPipe) blogId: string,
    @Req() req: Request,
  ) {
    return this.live.addArticle(actor, id, blogId, this.client(req));
  }

  @StaffOnly('news.read', 'live.update')
  @Delete(':id/live-blogs/:blogId')
  remove(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('blogId', ParseUUIDPipe) blogId: string,
    @Req() req: Request,
  ) {
    return this.live.removeArticle(actor, id, blogId, this.client(req));
  }

  private client(req: Request) {
    return clientInfo(req, this.config.get('site', { infer: true }).adminKey);
  }
}
