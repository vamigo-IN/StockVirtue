import {
  Body,
  Controller,
  Get,
  HttpException,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { changeText, dayLabel, points } from '../challenge/challenge-rules';
import { ChallengeSettlerService } from '../challenge/challenge-settler.service';
import { ChallengeService } from '../challenge/challenge.service';
import { isValidYmd } from '../common/market-calendar';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { layout } from './admin-views';
import { challengeBody } from './challenge-views';

type Form = Record<string, unknown>;

const PAGE = '/admin/daily-challenge';
const AUDITED = [
  'challenge.close',
  'challenge.cancel',
  'challenge.on',
  'challenge.off',
] as const;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => Number(str(v).replace(/[,\s]/g, '') || NaN);

/**
 * The admin console's Daily challenge page. Days open and settle by
 * themselves; every choice made here is written to the audit log.
 */
@Controller('admin/daily-challenge')
@UseGuards(AdminGuard)
export class ChallengeAdminController {
  private readonly logger = new Logger(ChallengeAdminController.name);

  constructor(
    private readonly challenge: ChallengeService,
    private readonly settler: ChallengeSettlerService,
    private readonly auth: AdminAuthService,
    private readonly audit: AdminAuditService,
  ) {}

  @Get()
  async page(
    @Req() req: Request,
    @Res() res: Response,
    @Query() query: Form,
  ): Promise<void> {
    const message = str(query.msg).slice(0, 400);
    const [view, history, adminEmail] = await Promise.all([
      this.challenge.adminView(),
      this.audit.recent([...AUDITED], 15),
      this.adminEmail(req),
    ]);
    res.type('html');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.send(
      layout({
        title: 'Daily challenge',
        current: 'daily-challenge',
        adminEmail,
        body: challengeBody({
          view,
          history,
          notice: message ? { ok: query.ok === '1', message } : null,
        }),
      }),
    );
  }

  @Post('on')
  turnOn(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.turn(req, res, true);
  }

  @Post('off')
  turnOff(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.turn(req, res, false);
  }

  /** Sets a day's closes by hand and marks every answer again. */
  @Post(':day/close')
  async close(
    @Req() req: Request,
    @Res() res: Response,
    @Param('day') day: string,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'close', async () => {
      const closes = {
        close: num(body?.close),
        previousClose: num(body?.previous),
      };
      await this.settler.setClose(
        dayOf(day),
        closes,
        await this.adminEmail(req),
      );
      const p = (v: number) => Math.round(v * 100);
      const what = `${dayLabel(day)}: ${points(p(closes.previousClose))} to ${points(p(closes.close))} (${changeText(p(closes.close), p(closes.previousClose))})`;
      await this.record(req, 'challenge.close', day, what);
      return `${what} was set, and its answers were marked again.`;
    });
  }

  @Post(':day/cancel')
  async cancel(
    @Req() req: Request,
    @Res() res: Response,
    @Param('day') day: string,
  ): Promise<void> {
    await this.act(res, 'cancel', async () => {
      await this.settler.cancel(dayOf(day), await this.adminEmail(req));
      await this.record(req, 'challenge.cancel', day, dayLabel(day));
      return `The question for ${dayLabel(day)} was called off.`;
    });
  }

  // ─── Helpers ──────────────────────────────────────────────────────

  private async turn(req: Request, res: Response, on: boolean): Promise<void> {
    await this.act(res, 'switch', async () => {
      await this.challenge.turn(on);
      await this.record(
        req,
        on ? 'challenge.on' : 'challenge.off',
        null,
        on ? 'The daily challenge is on' : 'The daily challenge is off',
      );
      return on
        ? 'The daily challenge is on. The next question opens within a minute of the next close, or now if the market is shut.'
        : 'The daily challenge is off. The app no longer shows it.';
    });
  }

  /** Does it and goes back to the page with what happened. */
  private async act(
    res: Response,
    what: string,
    run: () => Promise<string>,
  ): Promise<void> {
    let message: string;
    let ok = true;
    try {
      message = await run();
    } catch (err) {
      ok = false;
      if (err instanceof HttpException) message = err.message;
      else {
        this.logger.error(`${what} failed: ${(err as Error).message}`);
        message = 'Something went wrong. Try again.';
      }
    }
    const qs = new URLSearchParams({ msg: message, ok: ok ? '1' : '0' });
    res.redirect(303, `${PAGE}?${qs.toString()}`);
  }

  private async record(
    req: Request,
    action: (typeof AUDITED)[number],
    target: string | null,
    detail: string,
  ): Promise<void> {
    await this.audit.log({
      adminId: (req as Request & { adminId?: string }).adminId ?? null,
      adminEmail: await this.adminEmail(req),
      action,
      target,
      detail,
      ip: req.ip ?? null,
    });
  }

  private async adminEmail(req: Request): Promise<string> {
    const token = readCookie(req.headers.cookie, ADMIN_COOKIE_NAME);
    const payload = this.auth.verifySessionCookie(token);
    if (!payload) return 'unknown';
    const admin = await this.auth.findAdmin(payload.aid);
    return admin?.email ?? 'unknown';
  }
}

function dayOf(raw: string): string {
  if (!isValidYmd(raw)) throw new HttpException('No such day.', 400);
  return raw;
}
