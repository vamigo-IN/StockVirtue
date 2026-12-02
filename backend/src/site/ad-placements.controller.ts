import {
  Body,
  Controller,
  Get,
  Header,
  Put,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Type } from 'class-transformer';
import { IsInt, IsObject, Min } from 'class-validator';
import type { Request } from 'express';
import { AppConfig } from '../config/configuration';
import { CurrentStaff, StaffOnly } from '../staff/staff-auth.guard';
import { clientInfo, StaffPrincipal } from '../staff/staff-request';
import { AdPlacementsService } from './ad-placements.service';

export class UpdateAdPlacementsDto {
  /** The version the page loaded (0 = never saved); stale saves get 409. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;

  /** Places by id; the service checks each one (ad-placements.ts). */
  @IsObject()
  placements!: Record<string, unknown>;
}

/**
 * The news pages' ads as the website reads them: public (every news page
 * shows them), only the places that are switched on with an ad.
 */
@Controller('site/ads')
export class AdPlacementsController {
  constructor(private readonly ads: AdPlacementsService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=30')
  list() {
    return this.ads.publicView();
  }
}

/** The ad places, edited in the portal (Ads). */
@Controller({ path: 'staff/site/config/ad-placements', version: '1' })
export class AdPlacementsStaffController {
  constructor(
    private readonly ads: AdPlacementsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('ads.manage')
  @Get()
  get(@CurrentStaff() actor: StaffPrincipal) {
    return this.ads.forStaff(actor);
  }

  @StaffOnly('ads.manage')
  @Put()
  update(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: UpdateAdPlacementsDto,
    @Req() req: Request,
  ) {
    return this.ads.update(
      actor,
      dto,
      clientInfo(req, this.config.get('site', { infer: true }).adminKey),
    );
  }
}
