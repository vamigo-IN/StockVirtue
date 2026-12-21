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
  type TournamentChanged,
  type TournamentFilter,
} from '../tournaments/organizer-admin.service';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { MAX_CHOSEN } from './admin-users.service';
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
import { chosenIds, plural } from './user-filters';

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
  ['page', 'Taken off their page on the website. They’re emailed why.'],
  ['cancelled', 'Cancelled. Participants and the organizer are told.'],
  ['unpublished', 'Taken off the public list. The organizer is emailed why.'],
  ['published', 'Back on the public list. The organizer is emailed.'],
]);

const TOURNAMENT_FILTERS: TournamentFilter[] = [
  'live',
  'upcoming',
  'ended',
  'cancelled',
  'empty',
  'unpublished',
  'all',
];

/** What the Hosted tournaments page's history lists from the audit log. */
const TOURNAMENT_ACTIONS = [
  'tournament.unpublish',
  'tournament.publish',
  'tournament.delete',
  'tournament.cancel',
] as const;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function filterOf(raw: unknown): TournamentFilter {
  return TOURNAMENT_FILTERS.includes(raw as TournamentFilter)
    ? (raw as TournamentFilter)
    : 'live';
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

  /** Takes the logo and/or their words off their page on the website. */
  @Post('organizers/:id/page')
  async clearPage(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const form = body ?? {};
    const what = { logo: form.logo === '1', about: form.about === '1' };
    const reason = this.reasonOf(form);
    if (typeof reason !== 'string') {
      return this.sendOrganizer(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    if (!what.logo && !what.about) {
      return this.sendOrganizer(
        req,
        res,
        id,
        {
          tone: 'bad',
          text: 'Nothing was done: tick the logo, their words, or both.',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.act(req, res, id, async () => {
      const o = await this.organizers.clearPage(id, what, reason);
      const gone = [what.logo ? 'logo' : '', what.about ? 'words' : '']
        .filter(Boolean)
        .join(' and ');
      await this.log(
        req,
        'organizer.page_clear',
        id,
        `${o.orgName}, ${gone}: ${reason}`,
      );
      return 'page';
    });
  }

  // ─── Hosted tournaments ──────────────────────────────────────────

  @Get('hosted-tournaments')
  async tournaments(
    @Req() req: Request,
    @Res() res: Response,
    @Query('status') rawStatus?: string,
    @Query('q') rawQ?: string,
    @Query('msg') rawMsg?: string,
    @Query('ok') ok?: string,
  ) {
    const filter = filterOf(rawStatus);
    const q = str(rawQ).slice(0, 100);
    const [rows, counts, history] = await Promise.all([
      this.organizers.tournaments(filter, q),
      this.organizers.tournamentCounts(),
      this.audit.recent([...TOURNAMENT_ACTIONS], 15),
    ]);
    // Echoed from a bulk action's redirect; the view escapes it.
    const text = str(rawMsg).slice(0, 400);
    await this.send(req, res, 'hosted-tournaments', {
      title: 'Hosted tournaments',
      body: hostedListBody({
        rows,
        counts,
        filter,
        q,
        history,
        notice: text ? { tone: ok === '1' ? 'good' : 'bad', text } : null,
      }),
    });
  }

  /** The list's buttons, for the ticked tournaments. */
  @Post('hosted-tournaments/bulk')
  async tournamentsBulk(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Form,
  ) {
    const form = body ?? {};
    const back = (text: string, ok: boolean) => {
      const qs = new URLSearchParams({
        status: filterOf(form.status),
        q: str(form.q).slice(0, 100),
        msg: text,
        ok: ok ? '1' : '0',
      });
      res.redirect(303, `/admin/hosted-tournaments?${qs.toString()}`);
    };
    const action = str(form.do);
    const ids = chosenIds(form.ids);
    const reason = str(form.reason)
      .trim()
      .slice(0, ORGANIZER_LIMITS.listingNote);
    if (ids.length === 0) return back('Tick at least one tournament.', false);
    if (ids.length > MAX_CHOSEN) {
      return back(`Tick at most ${MAX_CHOSEN} tournaments at a time.`, false);
    }
    let done: TournamentChanged[];
    let said: string;
    if (action === 'unpublish') {
      done = await this.organizers.unpublishTournaments(
        ids,
        reason,
        await this.adminEmail(req),
      );
      said = 'taken off the public list';
    } else if (action === 'publish') {
      done = await this.organizers.publishTournaments(ids);
      said = 'back on the public list';
    } else if (action === 'delete') {
      done = await this.organizers.deleteEmptyTournaments(ids, reason);
      said = 'deleted';
    } else {
      return back('Choose an action.', false);
    }
    await this.logTournaments(
      req,
      `tournament.${action}`,
      done,
      action === 'publish' ? '' : reason,
    );
    const left = ids.length - done.length;
    const why =
      action === 'unpublish'
        ? 'private, or unpublished already'
        : action === 'publish'
          ? 'not unpublished here'
          : 'people have joined, so it needs a reason on its own page';
    back(
      `${done.length ? `${plural(done.length, 'tournament')} ${said}. The organizers are emailed.` : 'Nothing changed.'}${left ? ` ${plural(left, 'tournament')} left as ${left === 1 ? 'it is' : 'they are'} (${why}).` : ''}`,
      done.length > 0,
    );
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

  @Post('hosted-tournaments/:id/unpublish')
  async unpublishTournament(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const reason = this.reasonOf(body ?? {}, ORGANIZER_LIMITS.listingNote);
    if (typeof reason !== 'string') {
      return this.sendTournament(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    const done = await this.organizers.unpublishTournaments(
      [id],
      reason,
      await this.adminEmail(req),
    );
    await this.logTournaments(req, 'tournament.unpublish', done, reason);
    if (done.length === 0) {
      return this.sendTournament(req, res, id, {
        tone: 'bad',
        text: 'Nothing changed: it wasn’t on the public list.',
      });
    }
    res.redirect(303, `/admin/hosted-tournaments/${id}?done=unpublished`);
  }

  @Post('hosted-tournaments/:id/publish')
  async publishTournament(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const done = await this.organizers.publishTournaments([id]);
    await this.logTournaments(req, 'tournament.publish', done);
    if (done.length === 0) {
      return this.sendTournament(req, res, id, {
        tone: 'bad',
        text: 'Nothing changed: it hadn’t been unpublished here.',
      });
    }
    res.redirect(303, `/admin/hosted-tournaments/${id}?done=published`);
  }

  @Post('hosted-tournaments/:id/delete')
  async deleteTournament(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ) {
    const reason = this.reasonOf(body ?? {}, ORGANIZER_LIMITS.listingNote);
    if (typeof reason !== 'string') {
      return this.sendTournament(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    let gone: TournamentChanged;
    try {
      gone = await this.organizers.deleteTournament(id, reason);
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
    await this.logTournaments(req, 'tournament.delete', [gone], reason);
    const qs = new URLSearchParams({
      status: 'all',
      msg: `“${gone.name}” is deleted. ${gone.participants ? 'Its participants and organizer' : 'Its organizer'} ${gone.participants ? 'are' : 'is'} told why.`,
      ok: '1',
    });
    res.redirect(303, `/admin/hosted-tournaments?${qs.toString()}`);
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

  private reasonOf(
    form: Form,
    max: number = ORGANIZER_LIMITS.decisionNote,
  ): string | Notice {
    const reason = str(form.reason).trim();
    if (reason.length < 5) {
      return { tone: 'bad', text: 'Nothing was done: say why (they’re told).' };
    }
    if (reason.length > max) {
      return {
        tone: 'bad',
        text: `Nothing was done: keep the reason under ${max} characters.`,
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
    const history = await this.audit.recent([...TOURNAMENT_ACTIONS], 20, {
      target: id,
    });
    await this.send(req, res, 'hosted-tournaments', {
      title: `Tournament: ${detail.tournament.name}`,
      body: hostedBody({ detail, history, notice }),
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

  /** One audit-log entry per tournament: who did what, and why. */
  private async logTournaments(
    req: Request,
    action: string,
    tournaments: TournamentChanged[],
    reason = '',
  ): Promise<void> {
    for (const t of tournaments) {
      await this.log(
        req,
        action,
        t.id,
        `${t.name} (${t.code}, by ${t.orgName}, ${t.participants} in it)${reason ? `. Why: ${reason}` : ''}`,
      );
    }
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
