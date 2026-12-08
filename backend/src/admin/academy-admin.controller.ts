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
import type { AcademyLesson } from '@prisma/client';
import { Request, Response } from 'express';
import {
  type ContentProblem,
  storedCards,
  storedQuestions,
  text,
} from '../learn/academy-content';
import {
  AcademyEditorService,
  EditRefused,
  StaleEdit,
} from '../learn/academy-editor.service';
import {
  KEPT,
  type LessonInput,
  type ModuleInput,
  type QuizKeep,
  bonusQuizFromForm,
  lessonFromForm,
  moduleFromForm,
  savedQuizInput,
} from '../learn/academy-forms';
import { quizStatus } from '../learn/bonus-quiz-rules';
import { BonusQuizzesService } from '../learn/bonus-quizzes.service';
import {
  type Notice,
  type QuizFormValues,
  academyLessonBody,
  academyListBody,
  academyModuleBody,
  blankQuiz,
  quizFormBody,
  quizListBody,
} from './academy-views';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { type LayoutOpts, layout } from './admin-views';

type Form = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a finished action says at the top of the page it lands on. */
const ACADEMY_DONE = new Map<string, string>([
  ['module-created', 'Module created. Add its lessons with “+ Lesson”.'],
  ['module-saved', 'Module saved.'],
  ['module-deleted', 'Module deleted.'],
  ['lesson-created', 'Lesson created.'],
  ['lesson-saved', 'Lesson saved.'],
  ['lesson-deleted', 'Lesson deleted.'],
]);

const QUIZ_DONE = new Map<string, string>([
  ['created', 'Quiz created.'],
  ['saved', 'Quiz saved.'],
  ['deleted', 'Quiz deleted.'],
  [
    'ended',
    'Quiz closed. In about a minute everyone who passed is ranked and the top three are paid.',
  ],
]);

const KEPT_CODES = Object.entries(KEPT) as [keyof typeof KEPT, string][];

function good(text: string): Notice {
  return { tone: 'good', text };
}

function bad(text: string): Notice {
  return { tone: 'bad', text };
}

function warn(text: string): Notice {
  return { tone: 'warn', text };
}

/** The version a form was drawn from; anything odd fails the stale check. */
function versionOf(form: Form): Date {
  const d = new Date(text(form.version));
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

function directionOf(form: Form): 'up' | 'down' | null {
  const d = text(form.direction);
  return d === 'up' || d === 'down' ? d : null;
}

function lessonInputOf(l: AcademyLesson): LessonInput {
  return {
    id: l.id,
    moduleId: l.moduleId,
    title: l.title,
    blurb: l.blurb,
    icon: l.icon,
    tint: l.tint,
    published: l.published,
    cards: storedCards(l.cards),
    quiz: storedQuestions(l.quiz),
  };
}

/**
 * The admin console's Trading Academy pages (owner, 8 Dec 2026): modules
 * and lessons with their quick quizzes, and bonus quizzes with rewards and
 * prizes. Every save is checked (academy-forms.ts), carries the version it
 * was drawn from, and is written to the audit log.
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AcademyAdminController {
  constructor(
    private readonly editor: AcademyEditorService,
    private readonly quizzes: BonusQuizzesService,
    private readonly auth: AdminAuthService,
    private readonly audit: AdminAuditService,
  ) {}

  // ─── Modules and lessons ─────────────────────────────────────────

  @Get('academy')
  async academy(
    @Req() req: Request,
    @Res() res: Response,
    @Query('done') done?: string,
  ) {
    const text = ACADEMY_DONE.get(done ?? '');
    await this.sendAcademyList(req, res, text ? good(text) : null);
  }

  @Get('academy/modules/new')
  async newModule(@Req() req: Request, @Res() res: Response) {
    await this.sendModule(req, res, {
      creating: true,
      input: { id: '', title: '', blurb: '', published: true },
      version: null,
    });
  }

  @Post('academy/modules')
  async createModule(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const { input, problems } = moduleFromForm(body ?? {}, { creating: true });
    const again = (status: number, notice: Notice | null) =>
      this.sendModule(req, res, {
        creating: true,
        input,
        version: null,
        problems,
        notice,
        status,
      });
    if (problems.length) return again(HttpStatus.BAD_REQUEST, null);
    try {
      await this.editor.createModule(input);
    } catch (err) {
      if (err instanceof EditRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message));
      }
      throw err;
    }
    await this.log(req, 'academy.module.create', input.id, input.title);
    res.redirect(303, '/admin/academy?done=module-created');
  }

  @Get('academy/modules/:id')
  async editModule(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const m = await this.editor.module(id);
    if (!m) return this.sendMissing(req, res, 'academy', 'That module');
    await this.sendModule(req, res, {
      creating: false,
      input: m,
      version: m.updatedAt.toISOString(),
    });
  }

  @Post('academy/modules/:id')
  async saveModule(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const form = body ?? {};
    const { input, problems } = moduleFromForm(
      { ...form, id },
      { creating: false },
    );
    const sent = text(form.version) || null;
    const again = (
      status: number,
      notice: Notice | null,
      version: string | null,
    ) =>
      this.sendModule(req, res, {
        creating: false,
        input,
        version,
        problems,
        notice,
        status,
      });
    if (problems.length) return again(HttpStatus.BAD_REQUEST, null, sent);
    try {
      await this.editor.updateModule(id, input, versionOf(form));
    } catch (err) {
      if (err instanceof StaleEdit) {
        const fresh = await this.editor.module(id);
        return again(
          HttpStatus.CONFLICT,
          bad(err.message),
          fresh?.updatedAt.toISOString() ?? sent,
        );
      }
      if (err instanceof EditRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message), sent);
      }
      throw err;
    }
    await this.log(req, 'academy.module.update', id, input.title);
    res.redirect(303, '/admin/academy?done=module-saved');
  }

  @Post('academy/modules/:id/delete')
  async deleteModule(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    try {
      await this.editor.deleteModule(id);
    } catch (err) {
      if (err instanceof EditRefused) {
        return this.sendAcademyList(
          req,
          res,
          bad(err.message),
          HttpStatus.BAD_REQUEST,
        );
      }
      throw err;
    }
    await this.log(req, 'academy.module.delete', id);
    res.redirect(303, '/admin/academy?done=module-deleted');
  }

  @Post('academy/modules/:id/move')
  async moveModule(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const direction = directionOf(body ?? {});
    if (direction) {
      await this.editor.moveModule(id, direction);
      await this.log(req, 'academy.module.move', id, direction);
    }
    res.redirect(303, '/admin/academy');
  }

  @Get('academy/lessons/new')
  async newLesson(
    @Req() req: Request,
    @Res() res: Response,
    @Query('module') moduleId?: string,
  ) {
    const modules = await this.editor.modules();
    if (!modules.length) {
      return this.sendAcademyList(
        req,
        res,
        bad('Make a module first: every lesson belongs to one.'),
      );
    }
    const chosen =
      modules.find((m) => m.id === moduleId) ?? modules[modules.length - 1];
    await this.sendLesson(req, res, {
      creating: true,
      input: {
        id: '',
        moduleId: chosen.id,
        title: '',
        blurb: '',
        icon: 'school',
        tint: '#22C55E',
        published: false,
        cards: [{ kind: 'note', heading: '', body: '' }],
        quiz: [],
      },
      version: null,
    });
  }

  @Post('academy/lessons')
  async createLesson(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const { input, problems } = lessonFromForm(body ?? {}, { creating: true });
    const again = (status: number, notice: Notice | null) =>
      this.sendLesson(req, res, {
        creating: true,
        input,
        version: null,
        problems,
        notice,
        status,
      });
    if (problems.length) return again(HttpStatus.BAD_REQUEST, null);
    try {
      await this.editor.createLesson(input);
    } catch (err) {
      if (err instanceof EditRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message));
      }
      throw err;
    }
    await this.log(req, 'academy.lesson.create', input.id, input.title);
    res.redirect(303, '/admin/academy?done=lesson-created');
  }

  @Get('academy/lessons/:id')
  async editLesson(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const lesson = await this.editor.lesson(id);
    if (!lesson) return this.sendMissing(req, res, 'academy', 'That lesson');
    await this.sendLesson(req, res, {
      creating: false,
      input: lessonInputOf(lesson),
      version: lesson.updatedAt.toISOString(),
    });
  }

  @Post('academy/lessons/:id')
  async saveLesson(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const form = body ?? {};
    const { input, problems } = lessonFromForm(
      { ...form, id },
      { creating: false },
    );
    const sent = text(form.version) || null;
    const again = (
      status: number,
      notice: Notice | null,
      version: string | null,
    ) =>
      this.sendLesson(req, res, {
        creating: false,
        input,
        version,
        problems,
        notice,
        status,
      });
    if (problems.length) return again(HttpStatus.BAD_REQUEST, null, sent);
    try {
      await this.editor.updateLesson(id, input, versionOf(form));
    } catch (err) {
      if (err instanceof StaleEdit) {
        const fresh = await this.editor.lesson(id);
        return again(
          HttpStatus.CONFLICT,
          bad(err.message),
          fresh?.updatedAt.toISOString() ?? sent,
        );
      }
      if (err instanceof EditRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message), sent);
      }
      throw err;
    }
    await this.log(req, 'academy.lesson.update', id, input.title);
    res.redirect(303, '/admin/academy?done=lesson-saved');
  }

  @Post('academy/lessons/:id/delete')
  async deleteLesson(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    await this.editor.deleteLesson(id);
    await this.log(req, 'academy.lesson.delete', id);
    res.redirect(303, '/admin/academy?done=lesson-deleted');
  }

  @Post('academy/lessons/:id/move')
  async moveLesson(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const direction = directionOf(body ?? {});
    try {
      if (direction) {
        await this.editor.moveLesson(id, direction);
        await this.log(req, 'academy.lesson.move', id, direction);
      }
    } catch (err) {
      if (!(err instanceof EditRefused)) throw err;
    }
    res.redirect(303, '/admin/academy');
  }

  // ─── Bonus quizzes ───────────────────────────────────────────────

  @Get('quizzes')
  async quizList(
    @Req() req: Request,
    @Res() res: Response,
    @Query('done') done?: string,
  ) {
    const text = QUIZ_DONE.get(done ?? '');
    await this.sendQuizList(req, res, text ? good(text) : null);
  }

  @Get('quizzes/new')
  async newQuiz(@Req() req: Request, @Res() res: Response) {
    await this.sendQuizForm(req, res, {
      id: null,
      values: { input: blankQuiz(new Date()) },
      version: null,
      status: null,
      locked: false,
      results: null,
    });
  }

  @Post('quizzes')
  async createQuiz(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const form = body ?? {};
    const { input, problems } = bonusQuizFromForm(form);
    const again = (status: number, notice: Notice | null) =>
      this.sendQuizForm(req, res, {
        id: null,
        values: {
          input,
          startsAtText: text(form.startsAt),
          endsAtText: text(form.endsAt),
        },
        version: null,
        status: null,
        locked: false,
        results: null,
        problems,
        notice,
        httpStatus: status,
      });
    if (problems.length) return again(HttpStatus.BAD_REQUEST, null);
    let id: string;
    try {
      id = (await this.quizzes.create(input)).id;
    } catch (err) {
      if (err instanceof EditRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message));
      }
      throw err;
    }
    await this.log(req, 'quiz.create', id, input.title);
    res.redirect(303, `/admin/quizzes/${id}?done=created`);
  }

  @Get('quizzes/:id')
  async editQuiz(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
    @Query('done') done?: string,
    @Query('kept') kept?: string,
  ) {
    const found = UUID.test(id) ? await this.quizzes.adminQuiz(id) : null;
    if (!found) return this.sendMissing(req, res, 'quizzes', 'That quiz');
    const { quiz, tries, entries } = found;
    const keptText = (kept ?? '')
      .split(',')
      .map((code) => KEPT_CODES.find(([k]) => k === code)?.[1])
      .filter((label): label is string => !!label);
    const doneText = QUIZ_DONE.get(done ?? '');
    const notice = doneText
      ? keptText.length
        ? warn(
            `${doneText} These stayed as they were, as the quiz is under way or over: ${keptText.join('; ')}.`,
          )
        : good(doneText)
      : null;
    await this.sendQuizForm(req, res, {
      id,
      values: { input: savedQuizInput(quiz) },
      version: quiz.updatedAt.toISOString(),
      status: quizStatus(quiz, new Date()),
      locked: tries > 0,
      results: { tries, entries },
      notice,
    });
  }

  @Post('quizzes/:id')
  async saveQuiz(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const found = UUID.test(id) ? await this.quizzes.adminQuiz(id) : null;
    if (!found) return this.sendMissing(req, res, 'quizzes', 'That quiz');
    const { quiz, tries, entries } = found;
    const form = body ?? {};
    const keep: QuizKeep = {
      saved: savedQuizInput(quiz),
      started: tries > 0,
      settled: quiz.finalizedAt !== null,
    };
    const { input, problems, ignored } = bonusQuizFromForm(form, keep);
    const sent = text(form.version) || null;
    const again = (
      status: number,
      notice: Notice | null,
      version: string | null,
    ) =>
      this.sendQuizForm(req, res, {
        id,
        values: {
          input,
          startsAtText: keep.started ? undefined : text(form.startsAt),
          endsAtText: keep.settled ? undefined : text(form.endsAt),
        },
        version,
        status: quizStatus(quiz, new Date()),
        locked: keep.started,
        results: { tries, entries },
        problems,
        notice,
        httpStatus: status,
      });
    if (problems.length) return again(HttpStatus.BAD_REQUEST, null, sent);
    let kept: string[];
    try {
      kept = (await this.quizzes.update(id, input, versionOf(form))).kept;
    } catch (err) {
      if (err instanceof StaleEdit) {
        const fresh = await this.quizzes.adminQuiz(id);
        return again(
          HttpStatus.CONFLICT,
          bad(err.message),
          fresh?.quiz.updatedAt.toISOString() ?? sent,
        );
      }
      if (err instanceof EditRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message), sent);
      }
      throw err;
    }
    const codes = KEPT_CODES.filter(
      ([, label]) => kept.includes(label) || ignored.includes(label),
    ).map(([code]) => code);
    await this.log(
      req,
      'quiz.update',
      id,
      codes.length ? `${input.title} (kept: ${codes.join(', ')})` : input.title,
    );
    res.redirect(
      303,
      `/admin/quizzes/${id}?done=saved${codes.length ? `&kept=${codes.join(',')}` : ''}`,
    );
  }

  @Post('quizzes/:id/delete')
  async deleteQuiz(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!UUID.test(id)) {
      return this.sendMissing(req, res, 'quizzes', 'That quiz');
    }
    try {
      await this.quizzes.remove(id);
    } catch (err) {
      if (err instanceof EditRefused) {
        return this.sendQuizList(
          req,
          res,
          bad(err.message),
          HttpStatus.BAD_REQUEST,
        );
      }
      throw err;
    }
    await this.log(req, 'quiz.delete', id);
    res.redirect(303, '/admin/quizzes?done=deleted');
  }

  @Post('quizzes/:id/end')
  async endQuiz(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!UUID.test(id)) {
      return this.sendMissing(req, res, 'quizzes', 'That quiz');
    }
    try {
      await this.quizzes.endNow(id);
    } catch (err) {
      if (err instanceof EditRefused) {
        return this.sendQuizList(
          req,
          res,
          bad(err.message),
          HttpStatus.BAD_REQUEST,
        );
      }
      throw err;
    }
    await this.log(req, 'quiz.end', id);
    res.redirect(303, `/admin/quizzes/${id}?done=ended`);
  }

  // ─── Pages ───────────────────────────────────────────────────────

  private async sendAcademyList(
    req: Request,
    res: Response,
    notice: Notice | null,
    status: number = HttpStatus.OK,
  ) {
    const modules = await this.editor.tree();
    await this.send(req, res, {
      title: 'Academy lessons',
      current: 'academy',
      body: academyListBody({ modules, notice }),
      status,
    });
  }

  private async sendModule(
    req: Request,
    res: Response,
    o: {
      creating: boolean;
      input: ModuleInput;
      version: string | null;
      problems?: ContentProblem[];
      notice?: Notice | null;
      status?: number;
    },
  ) {
    await this.send(req, res, {
      title: o.creating
        ? 'New module'
        : `Module: ${o.input.title || o.input.id}`,
      current: 'academy',
      body: academyModuleBody({
        creating: o.creating,
        input: o.input,
        version: o.version,
        problems: o.problems ?? [],
        notice: o.notice ?? null,
      }),
      status: o.status,
    });
  }

  private async sendLesson(
    req: Request,
    res: Response,
    o: {
      creating: boolean;
      input: LessonInput;
      version: string | null;
      problems?: ContentProblem[];
      notice?: Notice | null;
      status?: number;
    },
  ) {
    const [modules, learners] = await Promise.all([
      this.editor.modules(),
      o.creating
        ? Promise.resolve(undefined)
        : this.editor.learners(o.input.id),
    ]);
    await this.send(req, res, {
      title: o.creating
        ? 'New lesson'
        : `Lesson: ${o.input.title || o.input.id}`,
      current: 'academy',
      body: academyLessonBody({
        creating: o.creating,
        input: o.input,
        modules,
        version: o.version,
        problems: o.problems ?? [],
        notice: o.notice ?? null,
        learners,
      }),
      status: o.status,
    });
  }

  private async sendQuizList(
    req: Request,
    res: Response,
    notice: Notice | null,
    status: number = HttpStatus.OK,
  ) {
    const rows = await this.quizzes.adminList();
    await this.send(req, res, {
      title: 'Bonus quizzes',
      current: 'quizzes',
      body: quizListBody({ rows, notice }),
      status,
    });
  }

  private async sendQuizForm(
    req: Request,
    res: Response,
    o: {
      id: string | null;
      values: QuizFormValues;
      version: string | null;
      status: ReturnType<typeof quizStatus> | null;
      locked: boolean;
      results: Parameters<typeof quizFormBody>[0]['results'];
      problems?: ContentProblem[];
      notice?: Notice | null;
      httpStatus?: number;
    },
  ) {
    const title = o.values.input.title;
    await this.send(req, res, {
      title: o.id ? `Bonus quiz: ${title || 'untitled'}` : 'New bonus quiz',
      current: 'quizzes',
      body: quizFormBody({
        id: o.id,
        values: o.values,
        version: o.version,
        status: o.status,
        locked: o.locked,
        problems: o.problems ?? [],
        notice: o.notice ?? null,
        results: o.results,
      }),
      status: o.httpStatus,
    });
  }

  private async sendMissing(
    req: Request,
    res: Response,
    current: 'academy' | 'quizzes',
    what: string,
  ) {
    const back =
      current === 'academy'
        ? '<a href="/admin/academy" class="text-indigo-300 hover:underline">Back to the Academy</a>'
        : '<a href="/admin/quizzes" class="text-indigo-300 hover:underline">Back to bonus quizzes</a>';
    await this.send(req, res, {
      title: 'Not found',
      current,
      body: `<div class="text-sm text-zinc-300">${what} doesn’t exist (it may have been deleted). ${back}</div>`,
      status: HttpStatus.NOT_FOUND,
    });
  }

  private async send(
    req: Request,
    res: Response,
    page: {
      title: string;
      current: LayoutOpts['current'];
      body: string;
      status?: number;
    },
  ) {
    const adminEmail = await this.adminEmail(req);
    res.status(page.status ?? HttpStatus.OK).type('html');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.send(
      layout({
        title: page.title,
        current: page.current,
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
