import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AppConfig } from '../../config/configuration';
import { CurrentStaff, StaffOnly } from '../../staff/staff-auth.guard';
import { clientInfo, StaffPrincipal } from '../../staff/staff-request';
import { UpdateHubsDto } from './hubs.dto';
import { NewsHubsService } from './hubs.service';

/** Which categories the news section pages show, edited in the portal. */
@Controller({ path: 'staff/site/hubs', version: '1' })
export class NewsHubsController {
  constructor(
    private readonly hubs: NewsHubsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('site.manage')
  @Get()
  get() {
    return this.hubs.forStaff();
  }

  @StaffOnly('site.manage')
  @Put()
  update(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: UpdateHubsDto,
    @Req() req: Request,
  ) {
    return this.hubs.update(
      actor,
      dto,
      clientInfo(req, this.config.get('site', { infer: true }).adminKey),
    );
  }
}
