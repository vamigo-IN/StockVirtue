import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AppConfig } from '../config/configuration';
import { clientInfo } from '../staff/staff-request';
import {
  OrganizerAuthService,
  type OrganizerPrincipal,
} from './organizer-auth.service';

type OrganizerRequest = Request & { organizer?: OrganizerPrincipal };

/**
 * Signs the organizer in from the `x-organizer-session` header, which the
 * website's server sends from its httpOnly cookie (organizer/api route).
 */
@Injectable()
export class OrganizerAuthGuard implements CanActivate {
  constructor(
    private readonly auth: OrganizerAuthService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<OrganizerRequest>();
    const token = req.header('x-organizer-session') ?? '';
    const client = clientInfo(
      req,
      this.config.get('site', { infer: true }).adminKey,
    );
    req.organizer = await this.auth.authenticate(token, client);
    return true;
  }
}

/** The signed-in organizer (only behind OrganizerAuthGuard). */
export const CurrentOrganizer = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): OrganizerPrincipal => {
    const organizer = ctx
      .switchToHttp()
      .getRequest<OrganizerRequest>().organizer;
    if (!organizer) throw new ForbiddenException('Organizer session missing.');
    return organizer;
  },
);
