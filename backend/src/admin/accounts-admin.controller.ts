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
  MAIL_STRATEGIES,
  type MailAccount,
  type MailAccountForm,
  type MailStrategy,
  mailAccountFromForm,
} from '../mail/mail-accounts';
import {
  MailAccountRefused,
  MailAccountsService,
  StaleMailAccounts,
} from '../mail/mail-accounts.service';
import {
  BROKER_STRATEGIES,
  BROKER_SERVICES,
  type BrokerAccountForm,
  type BrokerAccountInfo,
  type BrokerStrategy,
  brokerAccountFromForm,
} from '../smartapi/broker-accounts';
import {
  BrokerAccountRefused,
  BrokerAccountsService,
  StaleBrokerAccounts,
} from '../smartapi/broker-accounts.service';
import { SmartApiService } from '../smartapi/smartapi.service';
import {
  type Notice,
  emailAccountFormBody,
  emailAccountsBody,
  smartapiAccountFormBody,
  smartapiAccountsBody,
} from './accounts-views';
import { AdminAuditService } from './admin-audit.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin-auth.guard';
import { ADMIN_COOKIE_NAME, readCookie } from './admin-session';
import { type LayoutOpts, layout } from './admin-views';

type Form = Record<string, unknown>;

/** An account id: "env-0" … "env-99", or a uuid. */
const ACCOUNT_ID =
  /^(?:env-\d{1,2}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** What a finished action says at the top of the list it lands on. */
const DONE = new Map<string, string>([
  ['created', 'Account added. It’s in use from now on.'],
  ['saved', 'Account saved.'],
  ['deleted', 'Account deleted.'],
  ['paused', 'Account paused. Nothing goes through it until you resume it.'],
  ['resumed', 'Account resumed.'],
  ['moved', 'Order saved.'],
  ['strategy', 'Saved: accounts are picked the new way from now on.'],
  ['woken', 'The account is used again from now on.'],
]);

const good = (text: string): Notice => ({ tone: 'good', text });
const bad = (text: string): Notice => ({ tone: 'bad', text });

function field(form: Form, name: string): string {
  const v = form[name];
  return (
    Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : ''
  ).trim();
}

/** The list version a form was drawn from; anything odd fails the stale check. */
function versionOf(form: Form): number {
  const n = Number(field(form, 'version'));
  return Number.isInteger(n) && n >= 0 ? n : -1;
}

function directionOf(form: Form): 'up' | 'down' | null {
  const d = field(form, 'direction');
  return d === 'up' || d === 'down' ? d : null;
}

/** A blank form for a new email account. */
function blankMailForm(): MailAccountForm {
  return {
    label: '',
    enabled: true,
    limits: { perMinute: null, perHour: null, perDay: null },
    groups: ['codes', 'account', 'updates', 'team'],
    smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: '' },
  };
}

/** An email account as its form shows it (never its password). */
function mailFormOf(a: MailAccount, defaultFrom: string): MailAccountForm {
  const form: MailAccountForm = {
    label: a.label,
    enabled: a.enabled,
    limits: a.limits,
    groups: a.groups,
  };
  if (a.source === 'admin' && a.server) {
    form.smtp = {
      host: a.server.host,
      port: a.server.port,
      secure: a.server.secure,
      user: a.server.user,
      pass: '',
      // The default sender is shown as the field's placeholder.
      from: a.server.from === defaultFrom ? '' : a.server.from,
    };
  }
  return form;
}

/** A SmartAPI account as its form shows it (never its keys). */
function brokerFormOf(a: BrokerAccountInfo): BrokerAccountForm {
  const form: BrokerAccountForm = {
    label: a.label,
    enabled: a.enabled,
    services: a.services,
  };
  if (a.source === 'admin') {
    form.creds = {
      clientCode: a.clientCode ?? '',
      apiKey: '',
      pin: '',
      totpSecret: '',
    };
  }
  return form;
}

/** A form sent back for fixing: the secrets typed are never written back. */
function withoutSecrets<T extends MailAccountForm | BrokerAccountForm>(
  input: T,
): T {
  if ('smtp' in input && input.smtp) {
    return { ...input, smtp: { ...input.smtp, pass: '' } };
  }
  if ('creds' in input && input.creds) {
    return {
      ...input,
      creds: { ...input.creds, apiKey: '', pin: '', totpSecret: '' },
    };
  }
  return input;
}

/**
 * The admin console's sending accounts (owner, 9 Dec 2026): Email accounts
 * (the SMTP accounts emails go out through) and SmartAPI accounts (the
 * Angel One accounts the market data comes from). Every change carries the
 * list version it was drawn from and is written to the audit log; secrets
 * are sealed by the services and never written into a page or the log.
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AccountsAdminController {
  constructor(
    private readonly mail: MailAccountsService,
    private readonly brokers: BrokerAccountsService,
    private readonly smartapi: SmartApiService,
    private readonly auth: AdminAuthService,
    private readonly audit: AdminAuditService,
  ) {}

  // ─── Email accounts ──────────────────────────────────────────────

  @Get('email-accounts')
  async emailAccounts(
    @Req() req: Request,
    @Res() res: Response,
    @Query('done') done?: string,
  ) {
    const text = DONE.get(done ?? '');
    await this.sendMailList(req, res, text ? good(text) : null);
  }

  @Post('email-accounts/strategy')
  async emailStrategy(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const form = body ?? {};
    const strategy = field(form, 'strategy') as MailStrategy;
    if (!MAIL_STRATEGIES.includes(strategy)) {
      return this.sendMailList(
        req,
        res,
        bad('Pick one of the ways.'),
        HttpStatus.BAD_REQUEST,
      );
    }
    const failed = await this.mailChange(req, res, () =>
      this.mail.setStrategy(strategy, versionOf(form)),
    );
    if (failed) return;
    await this.log(req, 'mail-accounts.strategy', undefined, strategy);
    res.redirect(303, '/admin/email-accounts?done=strategy');
  }

  @Get('email-accounts/new')
  async newEmailAccount(@Req() req: Request, @Res() res: Response) {
    const { version } = await this.mail.view();
    await this.sendMailForm(req, res, {
      creating: true,
      account: null,
      input: blankMailForm(),
      version,
    });
  }

  @Post('email-accounts')
  async createEmailAccount(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const form = body ?? {};
    const { input, problems } = mailAccountFromForm(form, {
      source: 'admin',
      creating: true,
    });
    const again = (status: number, notice: Notice | null, version: number) =>
      this.sendMailForm(req, res, {
        creating: true,
        account: null,
        input: withoutSecrets(input),
        version,
        problems,
        notice,
        status,
      });
    if (problems.length) {
      return again(HttpStatus.BAD_REQUEST, null, versionOf(form));
    }
    let id: string;
    try {
      id = await this.mail.create(input, versionOf(form));
    } catch (err) {
      if (err instanceof StaleMailAccounts) {
        const { version } = await this.mail.view();
        return again(HttpStatus.CONFLICT, bad(err.message), version);
      }
      if (err instanceof MailAccountRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message), versionOf(form));
      }
      throw err;
    }
    await this.log(req, 'mail-accounts.create', id, input.label);
    res.redirect(303, '/admin/email-accounts?done=created');
  }

  @Get('email-accounts/:id')
  async editEmailAccount(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const found = ACCOUNT_ID.test(id) ? await this.mail.account(id) : null;
    if (!found) return this.sendMissing(req, res, 'email-accounts');
    await this.sendMailForm(req, res, {
      creating: false,
      account: found.account,
      input: mailFormOf(found.account, this.mail.defaultFrom),
      version: found.version,
    });
  }

  @Post('email-accounts/:id')
  async saveEmailAccount(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const found = ACCOUNT_ID.test(id) ? await this.mail.account(id) : null;
    if (!found) return this.sendMissing(req, res, 'email-accounts');
    const form = body ?? {};
    const { input, problems } = mailAccountFromForm(
      form,
      found.account.source === 'env'
        ? { source: 'env' }
        : { source: 'admin', creating: false },
    );
    const again = (status: number, notice: Notice | null, version: number) =>
      this.sendMailForm(req, res, {
        creating: false,
        account: found.account,
        input: withoutSecrets(input),
        version,
        problems,
        notice,
        status,
      });
    if (problems.length) {
      return again(HttpStatus.BAD_REQUEST, null, versionOf(form));
    }
    try {
      await this.mail.update(id, input, versionOf(form));
    } catch (err) {
      if (err instanceof StaleMailAccounts) {
        return again(HttpStatus.CONFLICT, bad(err.message), found.version);
      }
      if (err instanceof MailAccountRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message), versionOf(form));
      }
      throw err;
    }
    await this.log(req, 'mail-accounts.update', id, input.label);
    res.redirect(303, '/admin/email-accounts?done=saved');
  }

  @Post('email-accounts/:id/enabled')
  async emailEnabled(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'email-accounts');
    const form = body ?? {};
    const enabled = field(form, 'enabled') === 'true';
    const failed = await this.mailChange(req, res, () =>
      this.mail.setEnabled(id, enabled, versionOf(form)),
    );
    if (failed) return;
    await this.log(
      req,
      enabled ? 'mail-accounts.resume' : 'mail-accounts.pause',
      id,
    );
    res.redirect(
      303,
      `/admin/email-accounts?done=${enabled ? 'resumed' : 'paused'}`,
    );
  }

  @Post('email-accounts/:id/move')
  async emailMove(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'email-accounts');
    const form = body ?? {};
    const direction = directionOf(form);
    if (!direction) return res.redirect(303, '/admin/email-accounts');
    const failed = await this.mailChange(req, res, () =>
      this.mail.move(id, direction, versionOf(form)),
    );
    if (failed) return;
    await this.log(req, 'mail-accounts.move', id, direction);
    res.redirect(303, '/admin/email-accounts?done=moved');
  }

  @Post('email-accounts/:id/delete')
  async emailDelete(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'email-accounts');
    const found = await this.mail.account(id);
    const failed = await this.mailChange(req, res, () =>
      this.mail.remove(id, versionOf(body ?? {})),
    );
    if (failed) return;
    await this.log(req, 'mail-accounts.delete', id, found?.account.label);
    res.redirect(303, '/admin/email-accounts?done=deleted');
  }

  @Post('email-accounts/:id/test')
  async emailTest(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'email-accounts');
    const to = await this.adminEmail(req);
    if (!to.includes('@')) {
      return this.sendMailList(
        req,
        res,
        bad('Your admin account has no email address to send the test to.'),
        HttpStatus.BAD_REQUEST,
      );
    }
    try {
      await this.mail.sendTest(id, to);
    } catch (err) {
      if (err instanceof MailAccountRefused) {
        await this.log(req, 'mail-accounts.test', id, 'failed');
        return this.sendMailList(
          req,
          res,
          bad(err.message),
          HttpStatus.BAD_GATEWAY,
        );
      }
      throw err;
    }
    await this.log(req, 'mail-accounts.test', id, 'sent');
    await this.sendMailList(
      req,
      res,
      good(
        `The test email went to ${to}. Check that inbox (and its spam folder).`,
      ),
    );
  }

  @Post('email-accounts/:id/wake')
  async emailWake(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'email-accounts');
    await this.mail.wake(id);
    await this.log(req, 'mail-accounts.wake', id);
    res.redirect(303, '/admin/email-accounts?done=woken');
  }

  // ─── SmartAPI accounts ───────────────────────────────────────────

  @Get('smartapi-accounts')
  async smartapiAccounts(
    @Req() req: Request,
    @Res() res: Response,
    @Query('done') done?: string,
  ) {
    const text = DONE.get(done ?? '');
    await this.sendBrokerList(req, res, text ? good(text) : null);
  }

  @Post('smartapi-accounts/strategy')
  async smartapiStrategy(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const form = body ?? {};
    const strategy = field(form, 'strategy') as BrokerStrategy;
    if (!BROKER_STRATEGIES.includes(strategy)) {
      return this.sendBrokerList(
        req,
        res,
        bad('Pick one of the ways.'),
        HttpStatus.BAD_REQUEST,
      );
    }
    const failed = await this.brokerChange(req, res, () =>
      this.brokers.setStrategy(strategy, versionOf(form)),
    );
    if (failed) return;
    await this.log(req, 'smartapi-accounts.strategy', undefined, strategy);
    res.redirect(303, '/admin/smartapi-accounts?done=strategy');
  }

  @Get('smartapi-accounts/new')
  async newSmartapiAccount(@Req() req: Request, @Res() res: Response) {
    const { version } = await this.brokers.view();
    await this.sendBrokerForm(req, res, {
      creating: true,
      account: null,
      input: {
        label: '',
        enabled: true,
        services: [...BROKER_SERVICES],
        creds: { clientCode: '', apiKey: '', pin: '', totpSecret: '' },
      },
      version,
    });
  }

  @Post('smartapi-accounts')
  async createSmartapiAccount(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
  ) {
    const form = body ?? {};
    const { input, problems } = brokerAccountFromForm(form, {
      source: 'admin',
      creating: true,
    });
    const again = (status: number, notice: Notice | null, version: number) =>
      this.sendBrokerForm(req, res, {
        creating: true,
        account: null,
        input: withoutSecrets(input),
        version,
        problems,
        notice,
        status,
      });
    if (problems.length) {
      return again(HttpStatus.BAD_REQUEST, null, versionOf(form));
    }
    let id: string;
    try {
      id = await this.brokers.create(input, versionOf(form));
    } catch (err) {
      if (err instanceof StaleBrokerAccounts) {
        const { version } = await this.brokers.view();
        return again(HttpStatus.CONFLICT, bad(err.message), version);
      }
      if (err instanceof BrokerAccountRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message), versionOf(form));
      }
      throw err;
    }
    await this.log(req, 'smartapi-accounts.create', id, input.label);
    res.redirect(303, '/admin/smartapi-accounts?done=created');
  }

  @Get('smartapi-accounts/:id')
  async editSmartapiAccount(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const found = ACCOUNT_ID.test(id) ? await this.brokers.account(id) : null;
    if (!found) return this.sendMissing(req, res, 'smartapi-accounts');
    await this.sendBrokerForm(req, res, {
      creating: false,
      account: found.account,
      input: brokerFormOf(found.account),
      version: found.version,
    });
  }

  @Post('smartapi-accounts/:id')
  async saveSmartapiAccount(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    const found = ACCOUNT_ID.test(id) ? await this.brokers.account(id) : null;
    if (!found) return this.sendMissing(req, res, 'smartapi-accounts');
    const form = body ?? {};
    const { input, problems } = brokerAccountFromForm(
      form,
      found.account.source === 'env'
        ? { source: 'env' }
        : { source: 'admin', creating: false },
    );
    const again = (status: number, notice: Notice | null, version: number) =>
      this.sendBrokerForm(req, res, {
        creating: false,
        account: found.account,
        input: withoutSecrets(input),
        version,
        problems,
        notice,
        status,
      });
    if (problems.length) {
      return again(HttpStatus.BAD_REQUEST, null, versionOf(form));
    }
    try {
      await this.brokers.update(id, input, versionOf(form));
    } catch (err) {
      if (err instanceof StaleBrokerAccounts) {
        return again(HttpStatus.CONFLICT, bad(err.message), found.version);
      }
      if (err instanceof BrokerAccountRefused) {
        return again(HttpStatus.BAD_REQUEST, bad(err.message), versionOf(form));
      }
      throw err;
    }
    await this.log(req, 'smartapi-accounts.update', id, input.label);
    res.redirect(303, '/admin/smartapi-accounts?done=saved');
  }

  @Post('smartapi-accounts/:id/enabled')
  async smartapiEnabled(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'smartapi-accounts');
    const form = body ?? {};
    const enabled = field(form, 'enabled') === 'true';
    const failed = await this.brokerChange(req, res, () =>
      this.brokers.setEnabled(id, enabled, versionOf(form)),
    );
    if (failed) return;
    await this.log(
      req,
      enabled ? 'smartapi-accounts.resume' : 'smartapi-accounts.pause',
      id,
    );
    res.redirect(
      303,
      `/admin/smartapi-accounts?done=${enabled ? 'resumed' : 'paused'}`,
    );
  }

  @Post('smartapi-accounts/:id/move')
  async smartapiMove(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'smartapi-accounts');
    const form = body ?? {};
    const direction = directionOf(form);
    if (!direction) return res.redirect(303, '/admin/smartapi-accounts');
    const failed = await this.brokerChange(req, res, () =>
      this.brokers.move(id, direction, versionOf(form)),
    );
    if (failed) return;
    await this.log(req, 'smartapi-accounts.move', id, direction);
    res.redirect(303, '/admin/smartapi-accounts?done=moved');
  }

  @Post('smartapi-accounts/:id/delete')
  async smartapiDelete(
    @Req() req: Request,
    @Body() body: Form,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'smartapi-accounts');
    const found = await this.brokers.account(id);
    const failed = await this.brokerChange(req, res, () =>
      this.brokers.remove(id, versionOf(body ?? {})),
    );
    if (failed) return;
    await this.log(req, 'smartapi-accounts.delete', id, found?.account.label);
    res.redirect(303, '/admin/smartapi-accounts?done=deleted');
  }

  @Post('smartapi-accounts/:id/check')
  async smartapiCheck(
    @Req() req: Request,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (!ACCOUNT_ID.test(id))
      return this.sendMissing(req, res, 'smartapi-accounts');
    let said: string;
    try {
      said = await this.smartapi.checkAccount(id);
    } catch (err) {
      if (err instanceof BrokerAccountRefused) {
        await this.log(req, 'smartapi-accounts.check', id, 'failed');
        return this.sendBrokerList(
          req,
          res,
          bad(err.message),
          HttpStatus.BAD_GATEWAY,
        );
      }
      throw err;
    }
    await this.log(req, 'smartapi-accounts.check', id, 'answered');
    await this.sendBrokerList(req, res, good(said));
  }

  // ─── Pages ───────────────────────────────────────────────────────

  /**
   * Runs a list change; on a refusal or a stale version draws the list
   * again with the reason and returns true (nothing more to do).
   */
  private async mailChange(
    req: Request,
    res: Response,
    change: () => Promise<void>,
  ): Promise<boolean> {
    try {
      await change();
      return false;
    } catch (err) {
      if (err instanceof StaleMailAccounts) {
        await this.sendMailList(
          req,
          res,
          bad(err.message),
          HttpStatus.CONFLICT,
        );
        return true;
      }
      if (err instanceof MailAccountRefused) {
        await this.sendMailList(
          req,
          res,
          bad(err.message),
          HttpStatus.BAD_REQUEST,
        );
        return true;
      }
      throw err;
    }
  }

  private async brokerChange(
    req: Request,
    res: Response,
    change: () => Promise<void>,
  ): Promise<boolean> {
    try {
      await change();
      return false;
    } catch (err) {
      if (err instanceof StaleBrokerAccounts) {
        await this.sendBrokerList(
          req,
          res,
          bad(err.message),
          HttpStatus.CONFLICT,
        );
        return true;
      }
      if (err instanceof BrokerAccountRefused) {
        await this.sendBrokerList(
          req,
          res,
          bad(err.message),
          HttpStatus.BAD_REQUEST,
        );
        return true;
      }
      throw err;
    }
  }

  private async sendMailList(
    req: Request,
    res: Response,
    notice: Notice | null,
    status: number = HttpStatus.OK,
  ) {
    const view = await this.mail.view();
    await this.send(req, res, {
      title: 'Email accounts',
      current: 'email-accounts',
      body: emailAccountsBody({
        strategy: view.strategy,
        version: view.version,
        rows: view.rows.map((r) => ({
          ...r,
          removable: this.mail.removable(r.account.id),
        })),
        warnings: view.warnings,
        notice,
        now: Date.now(),
      }),
      status,
    });
  }

  private async sendMailForm(
    req: Request,
    res: Response,
    o: {
      creating: boolean;
      account: MailAccount | null;
      input: MailAccountForm;
      version: number;
      problems?: { field: string; message: string }[];
      notice?: Notice | null;
      status?: number;
    },
  ) {
    const a = o.account;
    await this.send(req, res, {
      title: o.creating
        ? 'Add an email account'
        : `Email account: ${a?.label ?? ''}`,
      current: 'email-accounts',
      body: emailAccountFormBody({
        creating: o.creating,
        id: a?.id ?? null,
        source: a?.source ?? 'admin',
        slot: a?.slot ?? null,
        envServer: a?.source === 'env' ? a.server : null,
        input: o.input,
        version: o.version,
        problems: o.problems ?? [],
        notice: o.notice ?? null,
        defaultFrom: this.mail.defaultFrom,
      }),
      status: o.status,
    });
  }

  private async sendBrokerList(
    req: Request,
    res: Response,
    notice: Notice | null,
    status: number = HttpStatus.OK,
  ) {
    const [view, live] = await Promise.all([
      this.brokers.view(),
      this.smartapi.accountsStatus(),
    ]);
    const byId = new Map(live.map((s) => [s.id, s]));
    await this.send(req, res, {
      title: 'SmartAPI accounts',
      current: 'smartapi-accounts',
      body: smartapiAccountsBody({
        strategy: view.strategy,
        version: view.version,
        rows: view.accounts.map((account) => ({
          account,
          status: byId.get(account.id) ?? null,
          removable: this.brokers.removable(account.id),
        })),
        warnings: view.warnings,
        notice,
      }),
      status,
    });
  }

  private async sendBrokerForm(
    req: Request,
    res: Response,
    o: {
      creating: boolean;
      account: BrokerAccountInfo | null;
      input: BrokerAccountForm;
      version: number;
      problems?: { field: string; message: string }[];
      notice?: Notice | null;
      status?: number;
    },
  ) {
    const a = o.account;
    await this.send(req, res, {
      title: o.creating
        ? 'Add a SmartAPI account'
        : `SmartAPI account: ${a?.label ?? ''}`,
      current: 'smartapi-accounts',
      body: smartapiAccountFormBody({
        creating: o.creating,
        id: a?.id ?? null,
        source: a?.source ?? 'admin',
        slot: a?.slot ?? null,
        envClientCode: a?.source === 'env' ? a.clientCode : null,
        input: o.input,
        version: o.version,
        problems: o.problems ?? [],
        notice: o.notice ?? null,
      }),
      status: o.status,
    });
  }

  private async sendMissing(
    req: Request,
    res: Response,
    current: 'email-accounts' | 'smartapi-accounts',
  ) {
    const back =
      current === 'email-accounts'
        ? '<a href="/admin/email-accounts" class="text-indigo-300 hover:underline">Back to the email accounts</a>'
        : '<a href="/admin/smartapi-accounts" class="text-indigo-300 hover:underline">Back to the SmartAPI accounts</a>';
    await this.send(req, res, {
      title: 'Not found',
      current,
      body: `<div class="text-sm text-zinc-300">That account doesn’t exist (it may have been deleted). ${back}</div>`,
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
