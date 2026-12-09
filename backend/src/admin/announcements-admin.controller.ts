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
import { Request, Response } from 'express';
import {
  ANNOUNCEMENT_ID_RE,
  type Announcement,
  type AnnouncementProblem,
  announcementFromForm,
  announcementStatus,
  blankInput,
  inputOf,
  ticked,
} from '../announcements/announcements.config';
import {
  AnnouncementsService,
  MissingAnnouncement,
  StaleAnnouncement,
  TooManyAnnouncements,
} from '../announcements/announcements.service';
import { parseIstLocal } from '../learn/academy-forms';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { layout } from './admin-views';
import {
  type AnnouncementFormValues,
  type Notice,
  announcementFormBody,
  announcementsListBody,
} from './announcements-views';

type Form = Record<string, unknown>;

/** What a finished action says at the top of the page it lands on. */
const DONE = new Map<string, string>([
  ['created', 'Announcement created.'],
  ['saved', 'Announcement saved.'],
  [
    'shown-again',
    'Saved. Everyone sees it again, including those who had closed it.',
  ],
  ['deleted', 'Announcement deleted.'],
  ['published', 'Published.'],
  ['unpublished', 'Unpublished: the app stops showing it within a minute.'],
  ['settings', 'Banner settings saved.'],
]);

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/**
 * The admin console's Announcements pages (owner, 9 Dec 2026): public
 * notices in the app's Home banner, and whether the banner shows the
 * current bonus quiz. Every change is written to the audit log.
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AnnouncementsAdminController {
  constructor(
    private readonly announcements: AnnouncementsService,
    private readonly auth: AdminAuthService,
    private readonly audit: AdminAuditService,
  ) {}

  @Get('announcements')
  async list(
    @Req() req: Request,
    @Res() res: Response,
    @Query('done') done?: string,
  ) {
    const text = DONE.get(done ?? '');
    await this.sendList(req, res, text ? { tone: 'good', text } : null);
  }

  @Post('announcements/settings')
  async settings(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const show = ticked((body ?? {}).showBonusQuiz);
    await this.announcements.setShowBonusQuiz(show);
    await this.log(
      req,
      'announcements.settings',
      undefined,
      show ? 'bonus quiz shown' : 'bonus quiz hidden',
    );
    res.redirect(303, '/admin/announcements?done=settings');
  }

  @Get('announcements/new')
  async newOne(@Req() req: Request, @Res() res: Response) {
    await this.sendForm(req, res, {
      saved: null,
      values: { input: blankInput() },
      seen: null,
    });
  }

  @Post('announcements')
  async create(@Req() req: Request, @Body() body: Form, @Res() res: Response) {
    const form = body ?? {};
    const { input, problems } = announcementFromForm(form, parseIstLocal);
    const again = (status: number, notice: Notice | null) =>
      this.sendForm(req, res, {
        saved: null,
        values: { input, typed: typedOf(form) },
        seen: null,
        problems,
        notice,
        status,
      });
    if (problems.length) return again(HttpStatus.BAD_REQUEST, null);
    let made: Announcement;
    try {
      made = await this.announcements.create(input);
    } catch (err) {
      if (err instanceof TooManyAnnouncements) {
        return again(HttpStatus.BAD_REQUEST, {
          tone: 'bad',
          text: err.message,
        });
      }
      throw err;
    }
    await this.log(req, 'announcement.create', made.id, made.title);
    res.redirect(303, `/admin/announcements/${made.id}?done=created`);
  }

  @Get('announcements/:id')
  async edit(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Query('done') done?: string,
  ) {
    const found = ANNOUNCEMENT_ID_RE.test(id)
      ? await this.announcements.find(id)
      : null;
    if (!found) return this.sendMissing(req, res);
    const text = DONE.get(done ?? '');
    await this.sendForm(req, res, {
      saved: found,
      values: { input: inputOf(found) },
      seen: found.updatedAt,
      notice: text ? this.afterSave(found, text) : null,
    });
  }

  @Post('announcements/:id')
  async save(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const found = ANNOUNCEMENT_ID_RE.test(id)
      ? await this.announcements.find(id)
      : null;
    if (!found) return this.sendMissing(req, res);
    const form = body ?? {};
    const { input, problems } = announcementFromForm(form, parseIstLocal);
    const showAgain = ticked(form.showAgain);
    const again = (
      status: number,
      notice: Notice | null,
      saved: Announcement,
      seen: string,
    ) =>
      this.sendForm(req, res, {
        saved,
        values: { input, typed: typedOf(form) },
        seen,
        problems,
        notice,
        status,
      });
    const seen = str(form.seen);
    if (problems.length) {
      return again(HttpStatus.BAD_REQUEST, null, found, seen);
    }
    let saved: Announcement;
    try {
      saved = await this.announcements.update(id, input, seen, showAgain);
    } catch (err) {
      if (err instanceof StaleAnnouncement) {
        // Their changes: shown as saved now (theirs win), with the message.
        const fresh = await this.announcements.find(id);
        if (!fresh) return this.sendMissing(req, res);
        return this.sendForm(req, res, {
          saved: fresh,
          values: { input: inputOf(fresh) },
          seen: fresh.updatedAt,
          notice: { tone: 'bad', text: err.message },
          status: HttpStatus.CONFLICT,
        });
      }
      if (err instanceof MissingAnnouncement) {
        return this.sendMissing(req, res);
      }
      throw err;
    }
    await this.log(
      req,
      'announcement.update',
      id,
      showAgain
        ? `${saved.title} (shown again, v${saved.version})`
        : saved.title,
    );
    res.redirect(
      303,
      `/admin/announcements/${id}?done=${showAgain ? 'shown-again' : 'saved'}`,
    );
  }

  @Post('announcements/:id/published')
  async publish(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ANNOUNCEMENT_ID_RE.test(id)) return this.sendMissing(req, res);
    const published = str((body ?? {}).published) === 'true';
    try {
      const saved = await this.announcements.setPublished(id, published);
      await this.log(
        req,
        published ? 'announcement.publish' : 'announcement.unpublish',
        id,
        saved.title,
      );
    } catch (err) {
      if (err instanceof MissingAnnouncement) {
        return this.sendMissing(req, res);
      }
      throw err;
    }
    res.redirect(
      303,
      `/admin/announcements?done=${published ? 'published' : 'unpublished'}`,
    );
  }

  @Post('announcements/:id/move')
  async move(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ANNOUNCEMENT_ID_RE.test(id)) return this.sendMissing(req, res);
    const direction = str((body ?? {}).direction);
    if (direction === 'up' || direction === 'down') {
      try {
        await this.announcements.move(id, direction);
      } catch (err) {
        if (err instanceof MissingAnnouncement) {
          return this.sendMissing(req, res);
        }
        throw err;
      }
      await this.log(req, 'announcement.move', id, direction);
    }
    res.redirect(303, '/admin/announcements');
  }

  @Post('announcements/:id/delete')
  async remove(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ANNOUNCEMENT_ID_RE.test(id)) return this.sendMissing(req, res);
    try {
      const gone = await this.announcements.remove(id);
      await this.log(req, 'announcement.delete', id, gone.title);
    } catch (err) {
      // Already gone: deleting it again is done, too.
      if (!(err instanceof MissingAnnouncement)) throw err;
    }
    res.redirect(303, '/admin/announcements?done=deleted');
  }

  // ─── Pages ───────────────────────────────────────────────────────

  /** After a save: says so, and warns when the app won't show it yet. */
  private afterSave(a: Announcement, text: string): Notice {
    const status = announcementStatus(a, new Date());
    if (status === 'live') return { tone: 'good', text };
    const why =
      status === 'draft'
        ? 'It’s a draft (not published), so the app doesn’t show it.'
        : status === 'scheduled'
          ? 'The app shows it from its start time.'
          : 'Its end time has passed, so the app doesn’t show it.';
    return { tone: 'warn', text: `${text} ${why}` };
  }

  private async sendList(
    req: Request,
    res: Response,
    notice: Notice | null,
    status: number = HttpStatus.OK,
  ) {
    const doc = await this.announcements.fresh();
    await this.send(req, res, {
      title: 'Announcements',
      body: announcementsListBody({ doc, now: new Date(), notice }),
      status,
    });
  }

  private async sendForm(
    req: Request,
    res: Response,
    o: {
      saved: Announcement | null;
      values: AnnouncementFormValues;
      seen: string | null;
      problems?: AnnouncementProblem[];
      notice?: Notice | null;
      status?: number;
    },
  ) {
    await this.send(req, res, {
      title: o.saved ? `Announcement: ${o.saved.title}` : 'New announcement',
      body: announcementFormBody({
        saved: o.saved,
        values: o.values,
        seen: o.seen,
        now: new Date(),
        problems: o.problems ?? [],
        notice: o.notice ?? null,
      }),
      status: o.status,
    });
  }

  private async sendMissing(req: Request, res: Response) {
    await this.send(req, res, {
      title: 'Not found',
      body: '<div class="text-sm text-zinc-300">That announcement doesn’t exist (it may have been deleted). <a href="/admin/announcements" class="text-indigo-300 hover:underline">Back to announcements</a></div>',
      status: HttpStatus.NOT_FOUND,
    });
  }

  private async send(
    req: Request,
    res: Response,
    page: { title: string; body: string; status?: number },
  ) {
    const adminEmail = await this.adminEmail(req);
    res.status(page.status ?? HttpStatus.OK).type('html');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.send(
      layout({
        title: page.title,
        current: 'announcements',
        adminEmail,
        body: page.body,
      }),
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

/** The raw text of fields that may not have parsed, to show them back. */
function typedOf(form: Form): AnnouncementFormValues['typed'] {
  return {
    buttonLabel: str(form.buttonLabel),
    buttonTarget: str(form.buttonTarget),
    buttonUrl: str(form.buttonUrl),
    startsAt: str(form.startsAt),
    endsAt: str(form.endsAt),
    showAgain: ticked(form.showAgain),
  };
}
