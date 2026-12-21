import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { type CorporateAction, CorporateActionKind } from '@prisma/client';
import { Request, Response } from 'express';
import { exYmd } from '../corporate-actions/corporate-actions.applier';
import { describeAction } from '../corporate-actions/corporate-actions.parse';
import { CorporateActionsService } from '../corporate-actions/corporate-actions.service';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { layout } from './admin-views';
import {
  type ActionFormValues,
  type ActionsNotice,
  actionTabOf,
  corporateActionsBody,
} from './corporate-actions-views';

type Form = Record<string, unknown>;

const PAGE = '/admin/corporate-actions';
const AUDITED = [
  'corporate-action.skip',
  'corporate-action.allow',
  'corporate-action.add',
] as const;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** A number typed into the form; NaN when it isn't one. */
function num(v: unknown): number | undefined {
  const text = str(v).replace(/[,\s₹]/g, '');
  return text ? Number(text) : undefined;
}

const formOf = (body: Form): ActionFormValues => ({
  symbol: str(body.symbol).trim(),
  kind: str(body.kind),
  exDate: str(body.exDate),
  amount: str(body.amount),
  first: str(body.first),
  second: str(body.second),
  note: str(body.note),
});

/**
 * The admin console's Corporate actions page (owner, 18 Dec 2026): what NSE
 * lists, what was applied, and the few choices left to a person. Every
 * choice is written to the audit log.
 */
@Controller('admin/corporate-actions')
@UseGuards(AdminGuard)
export class CorporateActionsAdminController {
  private readonly logger = new Logger(CorporateActionsAdminController.name);

  constructor(
    private readonly actions: CorporateActionsService,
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
    await this.send(req, res, query, {
      notice: message ? { ok: query.ok === '1', message } : null,
      form: formOf({}),
    });
  }

  /** Reads NSE's list now, rather than at the next timed download. */
  @Post('read')
  async read(@Res() res: Response): Promise<void> {
    const report = await this.actions.sync();
    if (report.ok) void this.actions.tick();
    this.back(
      res,
      report.ok
        ? `NSE’s list was read: ${report.added} new, ${report.changed} changed.`
        : `NSE’s list wasn’t read: ${report.error ?? 'no reason given'}`,
      report.ok,
    );
  }

  @Post()
  async add(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Form,
  ): Promise<void> {
    const form = formOf(body ?? {});
    const kind = Object.values(CorporateActionKind).find(
      (k) => k === form.kind,
    );
    try {
      if (!kind) throw new HttpException('Choose what it is.', 400);
      const row = await this.actions.add(
        {
          symbol: form.symbol,
          kind,
          exDate: form.exDate,
          amount: num(form.amount),
          first: num(form.first),
          second: num(form.second),
          note: form.note,
        },
        await this.adminEmail(req),
      );
      await this.record(req, 'corporate-action.add', row);
      this.back(res, `${named(row)} was added.`, true);
    } catch (err) {
      await this.send(
        req,
        res,
        {},
        { notice: { ok: false, message: this.problemOf(err, 'add') }, form },
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  @Post(':id/skip')
  async skip(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ): Promise<void> {
    await this.decide(
      req,
      res,
      'corporate-action.skip',
      'won’t be applied',
      (by) => this.actions.skip(id, '', by),
    );
  }

  @Post(':id/allow')
  async allow(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ): Promise<void> {
    await this.decide(
      req,
      res,
      'corporate-action.allow',
      'will be applied on its ex-date (within a minute when that has come)',
      (by) => this.actions.allow(id, by),
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────

  private async decide(
    req: Request,
    res: Response,
    action: (typeof AUDITED)[number],
    said: string,
    run: (admin: string) => Promise<CorporateAction>,
  ): Promise<void> {
    try {
      const row = await run(await this.adminEmail(req));
      await this.record(req, action, row);
      this.back(res, `${named(row)} ${said}.`, true);
    } catch (err) {
      this.back(res, this.problemOf(err, action), false);
    }
  }

  private async send(
    req: Request,
    res: Response,
    query: Form,
    o: { notice: ActionsNotice | null; form: ActionFormValues },
    status: number = HttpStatus.OK,
  ): Promise<void> {
    const [list, history, adminEmail] = await Promise.all([
      this.actions.list(),
      this.audit.recent([...AUDITED], 15),
      this.adminEmail(req),
    ]);
    res.status(status).type('html');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.send(
      layout({
        title: 'Corporate actions',
        current: 'corporate-actions',
        adminEmail,
        body: corporateActionsBody({
          list,
          tab: actionTabOf(query.tab),
          q: str(query.q).slice(0, 60),
          page: parseInt(str(query.page), 10) || 1,
          history,
          ...o,
        }),
      }),
    );
  }

  private back(res: Response, message: string, ok: boolean): void {
    const qs = new URLSearchParams({ msg: message, ok: ok ? '1' : '0' });
    res.redirect(303, `${PAGE}?${qs.toString()}`);
  }

  /** What to show the admin; anything unexpected is logged, not shown. */
  private problemOf(err: unknown, what: string): string {
    if (err instanceof HttpException) return err.message;
    this.logger.error(`${what} failed: ${(err as Error).message}`);
    return 'Something went wrong. Try again.';
  }

  private async record(
    req: Request,
    action: (typeof AUDITED)[number],
    row: CorporateAction,
  ): Promise<void> {
    await this.audit.log({
      adminId: (req as Request & { adminId?: string }).adminId ?? null,
      adminEmail: await this.adminEmail(req),
      action,
      target: row.id,
      detail: `${named(row)}${row.note ? `. ${row.note}` : ''}`,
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

/** "BOSCHLTD split: 1 share into 5 (ex-date 2026-12-23)" */
const named = (a: CorporateAction): string =>
  `${a.symbol} ${describeAction(a)} (ex-date ${exYmd(a)})`;
