import {
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { EmailDeliveryStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import type { Request } from 'express';
import { AppConfig } from '../config/configuration';
import { CurrentStaff, StaffOnly } from '../staff/staff-auth.guard';
import { clientInfo, StaffPrincipal } from '../staff/staff-request';
import { StaffModule } from '../staff/staff.module';
import { MailAdminService } from './mail-admin.service';
import { MAIL_LANES, MailLane } from './mail.types';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Filters of the Email delivery page. */
export class DeliveryQueryDto {
  @IsOptional()
  @IsIn(Object.values(EmailDeliveryStatus))
  status?: EmailDeliveryStatus;

  @IsOptional()
  @Matches(/^[a-z0-9-]{1,40}$/)
  kind?: string;

  @IsOptional()
  @IsIn(MAIL_LANES as readonly string[])
  lane?: MailLane;

  @IsOptional() @Matches(YMD) from?: string;
  @IsOptional() @Matches(YMD) to?: string;

  /** Part of the recipient's address. */
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) q?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

/**
 * The portal's email delivery routes (/api/v1/staff/mail/…):
 *  - the Email delivery page: counts, the log and Retry (mail.view,
 *    mail.manage);
 *  - for anyone signed in, the status of an email they asked for (polled
 *    after "Email queued") and their alerts for emails that couldn't be
 *    delivered.
 * Every route needs a staff session. They skip the global per-IP throttle:
 * every portal call comes from the web server's IP, and the portal polls
 * these (cheap) reads while an email is on its way.
 */
@SkipThrottle()
@Controller({ path: 'staff/mail', version: '1' })
export class MailAdminController {
  constructor(
    private readonly mail: MailAdminService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @StaffOnly('mail.view')
  @Get('summary')
  summary() {
    return this.mail.summary();
  }

  @StaffOnly('mail.view')
  @Get('deliveries')
  list(@Query() q: DeliveryQueryDto) {
    return this.mail.list(q);
  }

  /** An email the caller asked for (or any, with mail.view). */
  @StaffOnly()
  @Get('deliveries/:id')
  status(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.mail.status(actor, id);
  }

  @StaffOnly('mail.manage')
  @Post('deliveries/:id/retry')
  @HttpCode(200)
  retry(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.mail.retry(
      actor,
      id,
      clientInfo(req, this.config.get('site', { infer: true }).adminKey),
    );
  }

  /** The caller's own emails that couldn't be delivered. */
  @StaffOnly()
  @Get('alerts')
  alerts(@CurrentStaff() actor: StaffPrincipal) {
    return this.mail.alerts(actor);
  }

  @StaffOnly()
  @Post('alerts/:id/dismiss')
  @HttpCode(200)
  dismiss(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.mail.dismiss(actor, id);
  }
}

/** The API's email delivery routes; the delivery log itself is MailModule's. */
@Module({
  imports: [StaffModule],
  controllers: [MailAdminController],
  providers: [MailAdminService],
})
export class MailAdminModule {}
