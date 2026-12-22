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
import {
  clip,
  dayLabel,
  optionLetter,
  type QuestionInput,
  rupees,
} from '../challenge/challenge-rules';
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
  'challenge.on',
  'challenge.off',
  'challenge.bonus',
  'challenge.question.add',
  'challenge.question.edit',
  'challenge.question.pin',
  'challenge.question.active',
  'challenge.question.delete',
  'challenge.swap',
  'challenge.answer',
  'challenge.cancel',
  // From the Nifty question, before the bank.
  'challenge.close',
] as const;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number =>
  Number(str(v).replace(/[,\s₹]/g, '') || NaN);
const ID = /^[A-Za-z0-9_-]{1,40}$/;

/** A question from the form: four answer boxes, a ticked right one. */
const questionOf = (body: Form): QuestionInput => ({
  prompt: str(body?.prompt),
  options: [0, 1, 2, 3].map((i) => str(body?.[`option${i}`])),
  answer: Number(str(body?.answer) || NaN),
  explanation: str(body?.explanation),
});

/**
 * The admin console's Daily challenge page: the question bank, the bonus,
 * and the few things a day may need (another question, a corrected answer,
 * calling it off). Days open and settle by themselves; every change made
 * here is written to the audit log.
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
          focus: ID.test(str(query.q)) ? str(query.q) : null,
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

  /** What a right answer earns. */
  @Post('settings')
  async settings(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'bonus', async () => {
      const bonus = num(body?.bonus);
      await this.challenge.setBonus(bonus);
      await this.record(req, 'challenge.bonus', null, `${rupees(bonus)}`);
      return bonus > 0
        ? `A right answer now earns ${rupees(bonus)} (virtual), the question open now included.`
        : 'A right answer now earns no bonus, the question open now included.';
    });
  }

  // ─── The question bank ────────────────────────────────────────────

  @Post('questions')
  async add(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'add', async () => {
      const q = await this.challenge.createQuestion(
        questionOf(body),
        await this.adminEmail(req),
      );
      await this.record(
        req,
        'challenge.question.add',
        q.id,
        clip(q.prompt, 160),
      );
      return {
        message: `Question #${q.position} was added at the end of the line.`,
        focus: q.id,
      };
    });
  }

  @Post('questions/:id')
  async edit(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'edit', async () => {
      const { question, cleared } = await this.challenge.updateQuestion(
        idOf(id),
        questionOf(body),
      );
      await this.record(
        req,
        'challenge.question.edit',
        question.id,
        clip(question.prompt, 160),
      );
      const gone =
        cleared > 0
          ? ` ${cleared} answer${cleared === 1 ? ' was' : 's were'} to an answer you took away: ${cleared === 1 ? 'that person' : 'those people'} can answer again.`
          : '';
      return {
        message: `Question #${question.position} was saved.${gone}`,
        focus: question.id,
      };
    });
  }

  @Post('questions/:id/move')
  async move(
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'move', async () => {
      await this.challenge.moveQuestion(idOf(id), str(body?.dir) === 'up');
      return { message: 'Moved.', focus: id };
    });
  }

  @Post('questions/:id/pin')
  async pin(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'pin', async () => {
      const day = str(body?.day).trim() || null;
      await this.challenge.pinQuestion(idOf(id), day);
      await this.record(
        req,
        'challenge.question.pin',
        id,
        day ? `Pinned to ${dayLabel(day)}` : 'Unpinned',
      );
      return {
        message: day
          ? `It will be asked on ${dayLabel(day)}.`
          : 'It’s no longer pinned to a day: it waits its turn in the line.',
        focus: id,
      };
    });
  }

  @Post('questions/:id/active')
  async active(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'active', async () => {
      const on = str(body?.on) === '1';
      await this.challenge.setActive(idOf(id), on);
      await this.record(
        req,
        'challenge.question.active',
        id,
        on ? 'Back in the line' : 'Taken out of the line',
      );
      return {
        message: on
          ? 'It’s back in the line.'
          : 'It’s out of the line: it won’t be asked until you put it back.',
        focus: id,
      };
    });
  }

  @Post('questions/:id/delete')
  async remove(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ): Promise<void> {
    await this.act(res, 'delete', async () => {
      const q = await this.challenge.deleteQuestion(idOf(id));
      await this.record(
        req,
        'challenge.question.delete',
        q.id,
        clip(q.prompt, 160),
      );
      return 'The question was deleted. Days that asked it keep their copy.';
    });
  }

  // ─── A day ────────────────────────────────────────────────────────

  /** Asks another bank question for the day taking answers. */
  @Post('days/:day/swap')
  async swap(
    @Req() req: Request,
    @Res() res: Response,
    @Param('day') day: string,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'swap', async () => {
      const { removed, question } = await this.challenge.swapOpen(
        dayOf(day),
        idOf(str(body?.question)),
        await this.adminEmail(req),
      );
      await this.record(
        req,
        'challenge.swap',
        day,
        `${dayLabel(day)}: ${clip(question.prompt, 140)}`,
      );
      const gone =
        removed > 0
          ? ` The ${removed} answer${removed === 1 ? '' : 's'} to the old question ${removed === 1 ? 'was' : 'were'} removed; ${removed === 1 ? 'that person' : 'those people'} can answer the new one.`
          : '';
      return `${dayLabel(day)} now asks question #${question.position}.${gone}`;
    });
  }

  /** Corrects a day's right answer; a settled day is marked again. */
  @Post('days/:day/answer')
  async answer(
    @Req() req: Request,
    @Res() res: Response,
    @Param('day') day: string,
    @Body() body: Form,
  ): Promise<void> {
    await this.act(res, 'answer', async () => {
      const index = Number(str(body?.answer) || NaN);
      const { settled } = await this.settler.setAnswer(
        dayOf(day),
        index,
        await this.adminEmail(req),
      );
      await this.record(
        req,
        'challenge.answer',
        day,
        `${dayLabel(day)}: ${optionLetter(index)}`,
      );
      return settled
        ? `${dayLabel(day)}’s right answer is now ${optionLetter(index)}, and its answers were marked again.`
        : `${dayLabel(day)}’s right answer is now ${optionLetter(index)}.`;
    });
  }

  @Post('days/:day/cancel')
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
        ? 'The daily challenge is on. A question opens within a minute when the market is open, or at the next open.'
        : 'The daily challenge is off. The app no longer shows it.';
    });
  }

  /** Does it and goes back to the page with what happened. */
  private async act(
    res: Response,
    what: string,
    run: () => Promise<string | { message: string; focus: string }>,
  ): Promise<void> {
    let message: string;
    let focus = '';
    let ok = true;
    try {
      const done = await run();
      if (typeof done === 'string') message = done;
      else ({ message, focus } = done);
    } catch (err) {
      ok = false;
      if (err instanceof HttpException) message = err.message;
      else {
        this.logger.error(`${what} failed: ${(err as Error).message}`);
        message = 'Something went wrong. Try again.';
      }
    }
    const qs = new URLSearchParams({ msg: message, ok: ok ? '1' : '0' });
    if (focus) qs.set('q', focus);
    res.redirect(303, `${PAGE}?${qs.toString()}${focus ? `#q-${focus}` : ''}`);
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

function idOf(raw: string): string {
  if (!ID.test(raw)) throw new HttpException('No such question.', 400);
  return raw;
}
