import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AppConfig } from '../config/configuration';
import { CurrentStaff, StaffOnly } from '../staff/staff-auth.guard';
import { clientInfo, StaffPrincipal } from '../staff/staff-request';
import { SearchConsoleSetupDto } from './search-console.dto';
import { SearchConsoleService } from './search-console.service';

/**
 * Google Search Console in the portal (Site settings › Search Console, and
 * the Google card on a story). Seeing needs seo.read; the setup, tests and
 * "Check now" need seo.update.
 */
@Controller({ path: 'staff/search-console', version: '1' })
export class SearchConsoleController {
  constructor(
    private readonly searchConsole: SearchConsoleService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('seo.read')
  @Get()
  view() {
    return this.searchConsole.view();
  }

  @StaffOnly('seo.update')
  @Put()
  save(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: SearchConsoleSetupDto,
    @Req() req: Request,
  ) {
    return this.searchConsole.save(
      actor,
      dto,
      clientInfo(req, this.config.get('site', { infer: true }).adminKey),
    );
  }

  /** Asks Google about the home page. */
  @StaffOnly('seo.update')
  @Post('test')
  @HttpCode(200)
  test() {
    return this.searchConsole.test();
  }

  @StaffOnly('seo.read')
  @Get('articles/:id')
  article(@Param('id', ParseUUIDPipe) id: string) {
    return this.searchConsole.articleView(id);
  }

  /** "Check now" on a published story. */
  @StaffOnly('seo.update')
  @Post('articles/:id/check')
  @HttpCode(200)
  check(@Param('id', ParseUUIDPipe) id: string) {
    return this.searchConsole.checkArticle(id);
  }
}
