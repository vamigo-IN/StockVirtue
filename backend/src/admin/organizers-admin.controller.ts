import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { OrganizerStatus } from '@prisma/client';
import { Request, Response } from 'express';
import {
  ORGANIZER_LIMITS,
  ORGANIZER_STATUSES,
  OrganizerActionError,
  OrganizerAdminService,
  type OrganizerLimitsInput,
  type TournamentFilter,
} from '../tournaments/organizer-admin.service';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { type LayoutOpts, layout } from './admin-views';
import {
  type HostedDetail,
  type Notice,
  type OrganizerTab,
  hostedBody,
  hostedListBody,
  organizerBody,
  organizersListBody,
} from './organizers-views';

type Form = Record<string, unknown>;

/** What a finished action says at the top of the page it lands on. */
const DONE = new Map<string, string>([
  ['approved', 'Approved. They’re emailed a link to choose their password.'],
  [
    'approved-again',
    'Approved. They already have a password: they’re emailed to sign in.',
  ],
  ['rejected', 'Turned down. They’re emailed the reason.'],
  [
    'suspended',
    'Suspended and signed out everywhere. They’re emailed the reason.',
  ],
  ['restored', 'Restored. They’re emailed that they can sign in again.'],
  ['link', 'A new password link is on its way (valid 7 days).'],
  ['settings', 'Saved.'],
  ['cancelled', 'Cancelled. Participants and the organizer are told.'],
]);

const TOURNAMENT_FILTERS: TournamentFilter[] = [
  'live',
  'upcoming',
  'ended',
  'cancelled',
  'all',
];

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** A whole number in [min, max], or null. */
function intIn(v: unknown, min: number, max: number): number | null {
  const s = str(v).trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

/**
 * The admin console's Organizers and Hosted tournaments pages (owner,
 * 9 Dec 2026). Organizers apply at stockvirtue.com/organizer; approving
 * emails them a link to choose a password. Every decision is written to
 * the audit log.
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class OrganizersAdminController {
  constructor(
    private readonly organizers: OrganizerAdminService,
    private readonly auth: AdminAuthService,
    private readonly audit: AdminAuditService,
  ) {}

  // ─── Organizers ──────────────────────────────────────────────────

  @Get('organizers')
  async list(
    @Req() req: Request,
    @Res() res: Response,
    @Query('status') rawStatus?: string,
    @Query('q') rawQ?: string,
    @Query('done') done?: string,
  ) {
    const status: OrganizerTab =
      rawStatus === 'ALL'
        ? 'ALL'
        : ORGANIZER_STATUSES.includes(rawStatus as OrganizerStatus)
          ? (rawStatus as OrganizerStatus)
          : 'PENDING';
    const q = str(rawQ).slice(0, 100);
    const [rows, counts] = await Promise.all([
      this.organizers.list(status === 'ALL' ? null : status, q),
      this.organizers.counts(),
    ]);
    const text = DONE.get(done ?? '');
    await this.send(req, res, 'organizers', {
      title: 'Organizers',
      body: organizersListBody({
        rows,
        counts,
        status,
        q,
        notice: text ? { tone: 'good', text } : null,
      }),
    });
  }

  @Get('organizers/:id')
  async one(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Query('done') done?: string,
  ) {
    const text = DONE.get(done ?? '');
    await this.sendOrganizer(
      req,
      res,
      id,
      text ? { tone: 'good', text } : null,
    );
  }

  @Post('organizers/:id/approve')
  async approve(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const limits = this.limitsOf(body ?? {});
    if ('problem' in limits) {
      return this.sendOrganizer(
        req,
        res,
        id,
        limits.problem,
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.act(req, res, id, async () => {
      const o = await this.organizers.approve(
        id,
        limits,
        await this.adminEmail(req),
      );
      await this.log(
        req,
        'organizer.approve',
        id,
        `${o.orgName} (${limits.maxActiveTournaments} at once, ${limits.maxParticipants} each)`,
      );
      return o.passwordHash ? 'approved-again' : 'approved';
    });
  }

  @Post('organizers/:id/reject')
  async reject(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const reason = this.reasonOf(body ?? {});
    if (typeof reason !== 'string') {
      return this.sendOrganizer(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    await this.act(req, res, id, async () => {
      const o = await this.organizers.reject(
        id,
        reason,
        await this.adminEmail(req),
      );
      await this.log(req, 'organizer.reject', id, `${o.orgName}: ${reason}`);
      return 'rejected';
    });
  }

  @Post('organizers/:id/suspend')
  async suspend(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const reason = this.reasonOf(body ?? {});
    if (typeof reason !== 'string') {
      return this.sendOrganizer(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    await this.act(req, res, id, async () => {
      const o = await this.organizers.suspend(
        id,
        reason,
        await this.adminEmail(req),
      );
      await this.log(req, 'organizer.suspend', id, `${o.orgName}: ${reason}`);
      return 'suspended';
    });
  }

  @Post('organizers/:id/restore')
  async restore(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    await this.act(req, res, id, async () => {
      const o = await this.organizers.restore(id, await this.adminEmail(req));
      await this.log(req, 'organizer.restore', id, o.orgName);
      return 'restored';
    });
  }

  @Post('organizers/:id/password-link')
  async passwordLink(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    await this.act(req, res, id, async () => {
      const o = await this.organizers.sendPasswordLink(id);
      await this.log(req, 'organizer.password_link', id, o.orgName);
      return 'link';
    });
  }

  @Post('organizers/:id/settings')
  async settings(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const form = body ?? {};
    const limits = this.limitsOf(form);
    if ('problem' in limits) {
      return this.sendOrganizer(
        req,
        res,
        id,
        limits.problem,
        HttpStatus.BAD_REQUEST,
      );
    }
    const note = str(form.adminNote).trim();
    if (note.length > ORGANIZER_LIMITS.adminNote) {
      return this.sendOrganizer(
        req,
        res,
        id,
        {
          tone: 'bad',
          text: `Keep the admin note under ${ORGANIZER_LIMITS.adminNote} characters.`,
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.act(req, res, id, async () => {
      const o = await this.organizers.saveSettings(id, {
        ...limits,
        adminNote: note || null,
      });
      await this.log(
        req,
        'organizer.settings',
        id,
        `${o.orgName} (${limits.maxActiveTournaments} at once, ${limits.maxParticipants} each)`,
      );
      return 'settings';
    });
  }

  // ─── Hosted tournaments ──────────────────────────────────────────

  @Get('hosted-tournaments')
  async tournaments(
    @Req() req: Request,
    @Res() res: Response,
    @Query('status') rawStatus?: string,
    @Query('q') rawQ?: string,
  ) {
    const filter = TOURNAMENT_FILTERS.includes(rawStatus as TournamentFilter)
      ? (rawStatus as TournamentFilter)
      : 'live';
    const q = str(rawQ).slice(0, 100);
    const [rows, counts] = await Promise.all([
      this.organizers.tournaments(filter, q),
      this.organizers.tournamentCounts(),
    ]);
    await this.send(req, res, 'hosted-tournaments', {
      title: 'Hosted tournaments',
      body: hostedListBody({ rows, counts, filter, q, notice: null }),
    });
  }

  @Get('hosted-tournaments/:id')
  async tournament(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Query('done') done?: string,
  ) {
    const text = DONE.get(done ?? '');
    await this.sendTournament(
      req,
      res,
      id,
      text ? { tone: 'good', text } : null,
    );
  }

  @Post('hosted-tournaments/:id/cancel')
  async cancelTournament(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const reason = this.reasonOf(body ?? {});
    if (typeof reason !== 'string') {
      return this.sendTournament(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    try {
      const name = await this.organizers.cancelTournament(id, reason);
      await this.log(req, 'tournament.cancel', id, `${name}: ${reason}`);
    } catch (err) {
      if (err instanceof OrganizerActionError) {
        return this.sendTournament(
          req,
          res,
          id,
          { tone: 'bad', text: err.message },
          HttpStatus.BAD_REQUEST,
        );
      }
      throw err;
    }
    res.redirect(303, `/admin/hosted-tournaments/${id}?done=cancelled`);
  }

  // ─── Pages ───────────────────────────────────────────────────────

  /** Runs an organizer action; lands on their page saying how it went. */
  private async act(
    req: Request,
    res: Response,
    id: string,
    run: () => Promise<string>,
  ): Promise<void> {
    let done: string;
    try {
      done = await run();
    } catch (err) {
      if (err instanceof OrganizerActionError) {
        return this.sendOrganizer(
          req,
          res,
          id,
          { tone: 'bad', text: err.message },
          HttpStatus.BAD_REQUEST,
        );
      }
      throw err;
    }
    res.redirect(303, `/admin/organizers/${id}?done=${done}`);
  }

  private limitsOf(form: Form): OrganizerLimitsInput | { problem: Notice } {
    const a = ORGANIZER_LIMITS.activeTournaments;
    const p = ORGANIZER_LIMITS.participants;
    const maxActiveTournaments = intIn(form.maxActiveTournaments, a.min, a.max);
    if (maxActiveTournaments === null) {
      return {
        problem: {
          tone: 'bad',
          text: `Nothing was saved: tournaments running at once must be ${a.min}–${a.max}.`,
        },
      };
    }
    const maxParticipants = intIn(form.maxParticipants, p.min, p.max);
    if (maxParticipants === null) {
      return {
        problem: {
          tone: 'bad',
          text: `Nothing was saved: participants per tournament must be ${p.min}–${p.max}.`,
        },
      };
    }
    return { maxActiveTournaments, maxParticipants };
  }

  private reasonOf(form: Form): string | Notice {
    const reason = str(form.reason).trim();
    if (reason.length < 5) {
      return { tone: 'bad', text: 'Nothing was done: say why (they’re told).' };
    }
    if (reason.length > ORGANIZER_LIMITS.decisionNote) {
      return {
        tone: 'bad',
        text: `Nothing was done: keep the reason under ${ORGANIZER_LIMITS.decisionNote} characters.`,
      };
    }
    return reason;
  }

  private async sendOrganizer(
    req: Request,
    res: Response,
    id: string,
    notice: Notice | null,
    status: number = HttpStatus.OK,
  ) {
    const found = await this.organizers.find(id);
    if (!found) return this.sendMissing(req, res, 'organizers');
    await this.send(req, res, 'organizers', {
      title: `Organizer: ${found.organizer.orgName}`,
      body: organizerBody({ ...found, notice }),
      status,
    });
  }

  private async sendTournament(
    req: Request,
    res: Response,
    id: string,
    notice: Notice | null,
    status: number = HttpStatus.OK,
  ) {
    const detail = (await this.organizers.tournament(
      id,
    )) as HostedDetail | null;
    if (!detail) return this.sendMissing(req, res, 'hosted-tournaments');
    await this.send(req, res, 'hosted-tournaments', {
      title: `Tournament: ${detail.tournament.name}`,
      body: hostedBody({ detail, notice }),
      status,
    });
  }

  private async sendMissing(
    req: Request,
    res: Response,
    current: 'organizers' | 'hosted-tournaments',
  ) {
    const back =
      current === 'organizers'
        ? '<a href="/admin/organizers" class="text-indigo-300 hover:underline">Back to organizers</a>'
        : '<a href="/admin/hosted-tournaments" class="text-indigo-300 hover:underline">Back to hosted tournaments</a>';
    await this.send(req, res, current, {
      title: 'Not found',
      body: `<div class="text-sm text-zinc-300">That doesn’t exist. ${back}</div>`,
      status: HttpStatus.NOT_FOUND,
    });
  }

  private async send(
    req: Request,
    res: Response,
    current: LayoutOpts['current'],
    page: { title: string; body: string; status?: number },
  ) {
    const adminEmail = await this.adminEmail(req);
    res.status(page.status ?? HttpStatus.OK).type('html');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.send(
      layout({ title: page.title, current, adminEmail, body: page.body }),
    );
  }

  // ─── Helpers (as AdminController's) ──────────────────────────────

  private async adminEmail(req: Request): Promise<string> {
    const token = readCookie(req.headers.cookie, ADMIN_COOKIE_NAME);
    const payload = this.auth.verifySessionCookie(token);
    if (!payload) return 'unknown';
    const admin = await this.auth.findAdmin(payload.aid);
    return admin?.email ?? 'unknown';
  }

  private async log(
    req: Request,
    action: string,
    target?: string,
    detail?: string,
  ): Promise<void> {
    const adminId = (req as Request & { adminId?: string }).adminId ?? null;
    await this.audit.log({
      adminId,
      adminEmail: await this.adminEmail(req),
      action,
      target,
      detail,
      ip: req.ip ?? null,
    });
  }
}
