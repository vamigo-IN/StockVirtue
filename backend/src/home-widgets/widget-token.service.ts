import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import type { AppConfig } from '../config/configuration';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { UsersService } from '../users/users.service';

const TTL_SECONDS = 90 * 24 * 60 * 60;
const TYPE = 'widget';

/**
 * The pass a phone's home-screen widgets fetch with. The app's own sign-in
 * can't serve: its refresh token works once, so a widget using it in the
 * background would sign the app out. This one opens GET /home-widgets and
 * nothing else: it is signed with a key of its own, which no other route
 * knows. The app takes a new one whenever it is used, and deletes it from
 * the phone on signing out; a phone the app isn't opened on for 90 days
 * stops asking.
 */
@Injectable()
export class WidgetTokenService {
  private readonly secret: string;

  constructor(
    private readonly jwt: JwtService,
    config: ConfigService<AppConfig, true>,
  ) {
    const { accessSecret } = config.get('jwt', { infer: true });
    this.secret = createHmac('sha256', accessSecret)
      .update('home-widgets')
      .digest('hex');
  }

  issue(userId: string, now = Date.now()) {
    return {
      token: this.jwt.sign(
        { sub: userId, type: TYPE },
        { secret: this.secret, algorithm: 'HS256', expiresIn: TTL_SECONDS },
      ),
      expiresAt: new Date(now + TTL_SECONDS * 1000).toISOString(),
    };
  }

  /** Whose pass it is, or null. */
  userOf(header: string | undefined): string | null {
    if (!header?.startsWith('Bearer ')) return null;
    try {
      const { sub, type } = this.jwt.verify<{ sub?: unknown; type?: unknown }>(
        header.slice(7).trim(),
        { secret: this.secret, algorithms: ['HS256'] },
      );
      return type === TYPE && typeof sub === 'string' ? sub : null;
    } catch {
      return null;
    }
  }
}

/** Lets a widget's pass in, under the same rules as the app's sign-in. */
@Injectable()
export class WidgetTokenGuard implements CanActivate {
  constructor(
    private readonly tokens: WidgetTokenService,
    private readonly users: UsersService,
    private readonly gate: NoticeGateService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const id = this.tokens.userOf(req.header('authorization'));
    const user = id ? await this.users.findById(id) : null;
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Open the app to sign in again.');
    }
    this.gate.assertOpen(user);
    (req as Request & { user?: unknown }).user = user;
    return true;
  }
}
