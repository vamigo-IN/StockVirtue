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
import { Request, Response } from 'express';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import {
  AdminRoomsService,
  MAX_DELETE_ROOMS,
  type RoomChanged,
} from './admin-rooms.service';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { MAX_CHOSEN } from './admin-users.service';
import { layout } from './admin-views';
import { roomFilterFrom, roomsQuery } from './room-filters';
import {
  ROOM_REASON_MAX,
  roomBody,
  roomsListBody,
  type RoomsNotice,
} from './rooms-views';
import { chosenIds, plural } from './user-filters';

type Form = Record<string, unknown>;

const ROOM_ACTIONS = ['room.unpublish', 'room.publish', 'room.delete'] as const;
type RoomAction = (typeof ROOM_ACTIONS)[number];

/** Rooms one audit-log entry names; more are spread over several entries. */
const ROOMS_PER_ENTRY = 25;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/**
 * The admin console's Rooms page (owner, 17 Dec 2026): the trading rooms and
 * tournaments people make in the app, with unpublish, publish again and
 * delete, for one room or many. Making rooms stays as it is in the app.
 * Every action is written to the audit log, and shown on the page.
 */
@Controller('admin/rooms')
@UseGuards(AdminGuard)
export class RoomsAdminController {
  private readonly logger = new Logger(RoomsAdminController.name);

  constructor(
    private readonly rooms: AdminRoomsService,
    private readonly auth: AdminAuthService,
    private readonly audit: AdminAuditService,
  ) {}

  @Get()
  async list(
    @Req() req: Request,
    @Res() res: Response,
    @Query() query: Form,
  ): Promise<void> {
    const page = parseInt(str(query.page), 10) || 1;
    const [list, history] = await Promise.all([
      this.rooms.list(roomFilterFrom(query), page),
      this.audit.recent([...ROOM_ACTIONS], 15),
    ]);
    await this.send(req, res, {
      title: 'Rooms and tournaments',
      body: roomsListBody({ list, history, notice: noticeFrom(query) }),
    });
  }

  /** The list's buttons: "unpublish:ticked", "delete:all" (abandoned)… */
  @Post('bulk')
  async bulk(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Form,
  ): Promise<void> {
    const form = body ?? {};
    const filter = roomFilterFrom(form);
    const back = (message: string, ok: boolean) =>
      res.redirect(
        303,
        `/admin/rooms?${roomsQuery(filter, { msg: message, ok: ok ? '1' : '0' })}`,
      );
    const [action, scope] = str(form.do).split(':');
    const reason = str(form.reason).trim().slice(0, ROOM_REASON_MAX);
    const all = action === 'delete' && scope === 'all';
    const ids = all ? [] : chosenIds(form.ids);
    if (!all && ids.length === 0) return back('Tick at least one room.', false);
    if (ids.length > MAX_CHOSEN) {
      return back(`Tick at most ${MAX_CHOSEN} rooms at a time.`, false);
    }
    try {
      if (action === 'unpublish') {
        const by = await this.adminEmail(req);
        const done = await this.rooms.unpublish(ids, reason, by);
        await this.record(req, 'room.unpublish', done, reason);
        const left = ids.length - done.length;
        return back(
          `${done.length ? `${plural(done.length, 'room')} taken off the public list. The hosts are told.` : 'Nothing changed.'}${left ? ` ${plural(left, 'room')} ${left === 1 ? 'was' : 'were'} not on it: private, or unpublished already.` : ''}`,
          done.length > 0,
        );
      }
      if (action === 'publish') {
        const done = await this.rooms.publish(ids);
        await this.record(req, 'room.publish', done);
        return back(
          done.length
            ? `${plural(done.length, 'room')} back on the public list. The hosts are told.`
            : 'Nothing changed: none of these had been unpublished here.',
          done.length > 0,
        );
      }
      if (action === 'delete') {
        const done = all
          ? await this.rooms.removeAbandoned(filter, reason)
          : await this.rooms.removeEmpty(ids, reason);
        await this.record(req, 'room.delete', done, reason);
        const kept = all ? 0 : ids.length - done.length;
        const more =
          all && done.length >= MAX_DELETE_ROOMS
            ? ' There are more: press Delete all again.'
            : '';
        return back(
          `${done.length ? `${plural(done.length, 'room')} deleted. The hosts are told.` : 'Nothing was deleted.'}${kept ? ` ${plural(kept, 'room')} kept: other people are in ${kept === 1 ? 'it' : 'them'}. Open ${kept === 1 ? 'it' : 'each'} to delete it and say why.` : ''}${more}`,
          done.length > 0,
        );
      }
      return back('Choose an action.', false);
    } catch (err) {
      return back(this.problemOf(err, `rooms ${action}`), false);
    }
  }

  @Get(':id')
  async one(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Query() query: Form,
  ): Promise<void> {
    await this.sendRoom(req, res, id, noticeFrom(query));
  }

  @Post(':id/unpublish')
  async unpublish(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ): Promise<void> {
    const reason = reasonOf(body);
    if (typeof reason !== 'string') {
      return this.sendRoom(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    const done = await this.rooms.unpublish(
      [id],
      reason,
      await this.adminEmail(req),
    );
    await this.record(req, 'room.unpublish', done, reason);
    this.backTo(
      res,
      id,
      done.length
        ? 'Taken off the public list. The host is told.'
        : 'Nothing changed: it wasn’t on the public list.',
      done.length > 0,
    );
  }

  @Post(':id/publish')
  async publish(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ): Promise<void> {
    const done = await this.rooms.publish([id]);
    await this.record(req, 'room.publish', done);
    this.backTo(
      res,
      id,
      done.length
        ? 'Published again. The host is told.'
        : 'Nothing changed: it hadn’t been unpublished here.',
      done.length > 0,
    );
  }

  @Post(':id/delete')
  async remove(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ): Promise<void> {
    const reason = reasonOf(body);
    if (typeof reason !== 'string') {
      return this.sendRoom(req, res, id, reason, HttpStatus.BAD_REQUEST);
    }
    let message: string;
    let ok = true;
    try {
      const gone = await this.rooms.remove(id, reason);
      await this.record(req, 'room.delete', [gone], reason);
      message = `“${gone.name}” is deleted. ${gone.members > 1 ? `The ${gone.members.toLocaleString('en-IN')} people in it are told why.` : 'The host is told why.'}`;
    } catch (err) {
      ok = false;
      message = this.problemOf(err, `delete room ${id}`);
    }
    res.redirect(
      303,
      `/admin/rooms?${new URLSearchParams({ msg: message, ok: ok ? '1' : '0' }).toString()}`,
    );
  }

  // ─── Pages ────────────────────────────────────────────────────────

  private async sendRoom(
    req: Request,
    res: Response,
    id: string,
    notice: RoomsNotice | null,
    status: number = HttpStatus.OK,
  ): Promise<void> {
    const view = await this.rooms.find(id);
    if (!view) {
      return this.send(req, res, {
        title: 'Room not found',
        body: '<div class="text-sm text-zinc-300">That room doesn’t exist (any more). <a href="/admin/rooms" class="text-indigo-300 hover:underline">All rooms</a></div>',
        status: HttpStatus.NOT_FOUND,
      });
    }
    const history = await this.audit.recent([...ROOM_ACTIONS], 20, {
      target: id,
      code: view.room.code,
    });
    await this.send(req, res, {
      title: `Room: ${view.room.name}`,
      body: roomBody({ view, history, notice }),
      status,
    });
  }

  private async send(
    req: Request,
    res: Response,
    page: { title: string; body: string; status?: number },
  ): Promise<void> {
    const adminEmail = await this.adminEmail(req);
    res.status(page.status ?? HttpStatus.OK).type('html');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.send(
      layout({
        title: page.title,
        current: 'rooms',
        adminEmail,
        body: page.body,
      }),
    );
  }

  private backTo(
    res: Response,
    id: string,
    message: string,
    ok: boolean,
  ): void {
    const qs = new URLSearchParams({ msg: message, ok: ok ? '1' : '0' });
    res.redirect(
      303,
      `/admin/rooms/${encodeURIComponent(id)}?${qs.toString()}`,
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────

  /** What to show the admin; anything unexpected is logged, not shown. */
  private problemOf(err: unknown, what: string): string {
    if (err instanceof HttpException) return err.message;
    this.logger.error(`${what} failed: ${(err as Error).message}`);
    return 'Something went wrong. Try again.';
  }

  /** Who did what to which rooms, and why, in the audit log. */
  private async record(
    req: Request,
    action: RoomAction,
    rooms: RoomChanged[],
    reason = '',
  ): Promise<void> {
    const adminId = (req as Request & { adminId?: string }).adminId ?? null;
    const adminEmail = await this.adminEmail(req);
    for (let i = 0; i < rooms.length; i += ROOMS_PER_ENTRY) {
      const some = rooms.slice(i, i + ROOMS_PER_ENTRY);
      await this.audit.log({
        adminId,
        adminEmail,
        action,
        target: some.length === 1 ? some[0].id : `${some.length} rooms`,
        detail: `${some.map(named).join('; ')}${reason ? `. Why: ${reason}` : ''}`,
        ip: req.ip ?? null,
      });
    }
  }

  private async adminEmail(req: Request): Promise<string> {
    const token = readCookie(req.headers.cookie, ADMIN_COOKIE_NAME);
    const payload = this.auth.verifySessionCookie(token);
    if (!payload) return 'unknown';
    const admin = await this.auth.findAdmin(payload.aid);
    return admin?.email ?? 'unknown';
  }
}

/** "Nifty Gang (ABC123, host Asha, 3 in it)"; the code starts the bracket
 *  so that a room's own page can find it (AdminAuditService.recent). */
function named(r: RoomChanged): string {
  return `${r.name} (${r.code}, host ${r.hostName}, ${r.members.toLocaleString('en-IN')} in it)`;
}

/** Echoed from an action's redirect; the view escapes it. */
function noticeFrom(query: Form): RoomsNotice | null {
  const message = str(query.msg).slice(0, 400);
  return message ? { ok: query.ok === '1', message } : null;
}

function reasonOf(body: Form | undefined): string | RoomsNotice {
  const reason = str(body?.reason).trim();
  if (reason.length < 5) {
    return { ok: false, message: 'Nothing was done: say why (they’re told).' };
  }
  if (reason.length > ROOM_REASON_MAX) {
    return {
      ok: false,
      message: `Nothing was done: keep the reason under ${ROOM_REASON_MAX} characters.`,
    };
  }
  return reason;
}
