import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  calendarOf,
  calendarView,
  marketStatus,
} from '../common/market-calendar';
import { AppConfig } from '../config/configuration';
import { HolidaysService } from '../market/holidays.service';
import { CurrentStaff, StaffOnly } from '../staff/staff-auth.guard';
import { clientInfo, StaffPrincipal } from '../staff/staff-request';
import {
  CalendarEntryDto,
  CalendarQueryDto,
  HolidayListImportDto,
} from './market-calendar.dto';
import { MarketCalendarService } from './market-calendar.service';
import { MarketClock } from './market-clock';

/**
 * The market calendar for the app and the website: regular hours per
 * segment, upcoming holidays and special sessions (Muhurat trading), and
 * whether each segment is open now. Public, computed from memory, and the
 * same for every caller, so shared caches may keep it briefly.
 */
@SkipThrottle()
@Controller({ path: 'market', version: '1' })
export class MarketCalendarController {
  constructor(
    private readonly holidays: HolidaysService,
    private readonly clock: MarketClock,
  ) {}

  /** Regular hours and every holiday or special session for `months` ahead. */
  @Get('calendar')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  calendar(@Query() q: CalendarQueryDto) {
    return calendarView(this.current(), this.clock.now(), q.months ?? 3);
  }

  /** Open or closed per segment now, the session, the next open and close. */
  @Get('status')
  @Header('Cache-Control', 'public, max-age=15, stale-while-revalidate=30')
  status() {
    return marketStatus(this.current(), this.clock.now());
  }

  private current() {
    return calendarOf(this.holidays.getCachedHolidayDates());
  }
}

/** The portal's Market calendar page (market.configure). */
@Controller({ path: 'staff/market/calendar', version: '1' })
export class MarketCalendarStaffController {
  constructor(
    private readonly calendar: MarketCalendarService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('market.configure')
  @Get()
  overview() {
    return this.calendar.overview();
  }

  @StaffOnly('market.configure')
  @Post()
  create(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: CalendarEntryDto,
    @Req() req: Request,
  ) {
    return this.calendar.create(actor, dto, this.client(req));
  }

  /** Fetch NSE's holiday list now, and save it. */
  @StaffOnly('market.configure')
  @Post('sync')
  sync(@CurrentStaff() actor: StaffPrincipal, @Req() req: Request) {
    return this.calendar.sync(actor, this.client(req));
  }

  /** Save NSE's holiday list from a file, when NSE refuses the server. */
  @StaffOnly('market.configure')
  @Post('import')
  importList(
    @CurrentStaff() actor: StaffPrincipal,
    @Body() dto: HolidayListImportDto,
    @Req() req: Request,
  ) {
    return this.calendar.importList(actor, dto.list, this.client(req));
  }

  @StaffOnly('market.configure')
  @Put(':id')
  update(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CalendarEntryDto,
    @Req() req: Request,
  ) {
    return this.calendar.update(actor, id, dto, this.client(req));
  }

  @StaffOnly('market.configure')
  @Delete(':id')
  @HttpCode(204)
  async remove(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    await this.calendar.remove(actor, id, this.client(req));
  }

  private client(req: Request) {
    return clientInfo(req, this.config.get('site', { infer: true }).adminKey);
  }
}
