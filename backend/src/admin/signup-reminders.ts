import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Job } from 'bullmq';
import { AppConfig } from '../config/configuration';
import { escapeHtml, MailService } from '../mail/mail.service';
import { MailMessage } from '../mail/mail.types';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queue.module';
import {
  hasRealName,
  listInWords,
  missingDetails,
  type RemindableStage,
  signupStage,
} from '../users/signup-stage';
import { type ReminderFilter, userFilterSql } from './user-filters';

/** At most one reminder a day for each person, however often they're sent. */
export const REMINDER_GAP_MS = 24 * 60 * 60 * 1000;
/** People looked up at a time while sending. */
const BATCH = 200;
/** The mail kind, as the delivery log and the Email delivery page name it. */
export const SIGNUP_REMINDER_KIND = 'signup-reminder';

/** One send from the admin console's Users page. */
export interface SignupReminderJob {
  stage: RemindableStage;
  /** These accounts only (if still in the stage); everyone in it otherwise. */
  ids?: string[];
  /** The page's search and reminder filter, when everyone was chosen. */
  q?: string;
  reminded?: ReminderFilter;
  /** The admin who sent it. */
  by: string;
}

export interface SignupReminderResult {
  sent: number;
  /** Already reminded in the last day, no longer in the stage, or not active. */
  skipped: number;
  failed: number;
}

const DAY = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'long',
  timeZone: 'Asia/Kolkata',
});

type Recipient = Prisma.UserGetPayload<{
  select: {
    id: true;
    status: true;
    displayName: true;
    emailAlias: true;
    emailVerified: true;
    passwordHash: true;
    phone: true;
    createdAt: true;
  };
}>;

/**
 * Sends the "finish signing up" emails, run by the worker. Each person still
 * in the stage, active, with an email and not reminded in the last day gets
 * one email on the bulk mail lane (rate-limited, retried) and a
 * SignupReminder row, which is what the Users page counts.
 *
 * Safe to run again (BullMQ retries a failed job): the email's job id is
 * fixed per send and person, so the delivery log never sends it twice, and
 * the one-a-day rule skips everyone already recorded.
 */
@Injectable()
export class SignupRemindersService {
  private readonly logger = new Logger(SignupRemindersService.name);
  private readonly siteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.siteUrl = config.get('smtp', { infer: true }).siteUrl;
  }

  async run(
    send: string,
    job: SignupReminderJob,
    progress?: (r: SignupReminderResult) => Promise<unknown>,
    now = new Date(),
  ): Promise<SignupReminderResult> {
    const result: SignupReminderResult = { sent: 0, skipped: 0, failed: 0 };
    const since = new Date(now.getTime() - REMINDER_GAP_MS);
    const ids = job.ids?.length ? job.ids : null;
    // Chosen people are sent to whatever the page's search; "everyone" is
    // whoever the page's filters match now.
    const filter = userFilterSql({
      stage: job.stage,
      q: ids ? '' : (job.q ?? ''),
      reminded: ids ? 'any' : (job.reminded ?? 'any'),
    });
    let cursor = '';
    for (;;) {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT u.id FROM users u
        WHERE ${filter}
          AND u.status = 'ACTIVE'
          AND u."emailAlias" IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM signup_reminders r
            WHERE r."userId" = u.id AND r."createdAt" > ${since}
          )
          AND u.id > ${cursor}
          ${ids ? Prisma.sql`AND u.id IN (${Prisma.join(ids)})` : Prisma.empty}
        ORDER BY u.id
        LIMIT ${BATCH}`;
      if (rows.length === 0) break;
      cursor = rows[rows.length - 1].id;
      const people = await this.prisma.user.findMany({
        where: { id: { in: rows.map((r) => r.id) } },
        select: {
          id: true,
          status: true,
          displayName: true,
          emailAlias: true,
          emailVerified: true,
          passwordHash: true,
          phone: true,
          createdAt: true,
        },
      });
      for (const person of people) {
        // The SQL and the app's own rule must agree; the app's rule wins.
        if (!person.emailAlias || signupStage(person) !== job.stage) {
          result.skipped++;
          continue;
        }
        try {
          const dispatch = await this.mail.enqueue(
            'bulk',
            this.message(person, job.stage),
            {
              kind: SIGNUP_REMINDER_KIND,
              sender: { kind: 'console' },
              context: { type: 'User', id: person.id },
              jobId: `${SIGNUP_REMINDER_KIND}-${send}-${person.id}`,
              // A Redis outage fails the send (retried later) instead of
              // pushing a whole batch past the bulk lane's rate limit.
              directFallback: false,
            },
          );
          await this.prisma.signupReminder.create({
            data: {
              userId: person.id,
              stage: job.stage,
              deliveryId:
                dispatch.via === 'console'
                  ? null
                  : (dispatch.deliveryId ?? null),
              sentBy: job.by.slice(0, 320),
            },
          });
          result.sent++;
        } catch (err) {
          result.failed++;
          this.logger.warn(
            `Sign-up reminder for ${person.id} failed: ${(err as Error).message}`,
          );
        }
      }
      await progress?.({ ...result });
    }
    if (ids) {
      // Chosen people the query left out: reminded today, finished, gone.
      result.skipped = ids.length - result.sent - result.failed;
    }
    return result;
  }

  /** The email for this stage, addressed to the person. */
  message(person: Recipient, stage: RemindableStage): MailMessage {
    const to = person.emailAlias as string;
    const app = `${this.siteUrl}/download`;
    if (stage === 'unverified') {
      const started = DAY.format(person.createdAt);
      return this.mail.compose({
        to,
        subject: 'Finish creating your StockVirtue account',
        heading: 'Your account is one step away',
        preheader: 'Confirm your email address to start practising.',
        bodyHtml: [
          this.mail.para('Hello,'),
          this.mail.para(
            `You started creating a StockVirtue account with this email address on <b>${escapeHtml(started)}</b>, but the address was never confirmed, so the account can’t be used yet.`,
          ),
          this.mail.para(
            'To finish, open the StockVirtue app and sign in with this email address and the password you chose. We’ll email you a code: enter it, and your account is ready.',
          ),
          this.mail.button('Open StockVirtue', app),
          this.mail.note(
            'Forgot the password? Tap “Forgot password” on the sign-in screen. Setting a new one confirms your email address too.',
          ),
          this.mail.note('Didn’t try to sign up? You can ignore this email.'),
        ].join(''),
        bodyText: `You started creating a StockVirtue account with this email address on ${started}, but the address was never confirmed, so the account can't be used yet.\n\nTo finish, open the StockVirtue app (${app}) and sign in with this email address and the password you chose. We'll email you a code: enter it, and your account is ready.\n\nForgot the password? Tap "Forgot password" on the sign-in screen. Setting a new one confirms your email address too.\n\nDidn't try to sign up? You can ignore this email.`,
      });
    }
    const missing = listInWords(missingDetails(person)) || 'a few details';
    const name = hasRealName(person.displayName)
      ? (person.displayName as string).trim()
      : null;
    return this.mail.compose({
      to,
      subject: 'Finish setting up your StockVirtue profile',
      heading: 'Almost there',
      preheader: `Add ${missing} to finish your profile.`,
      bodyHtml: [
        this.mail.para(name ? `Hi ${escapeHtml(name)},` : 'Hello,'),
        this.mail.para(
          `Your StockVirtue account is ready, but your profile still needs <b>${escapeHtml(missing)}</b>.`,
        ),
        this.mail.para(
          'Open the app: it asks for them straight away, and it takes under a minute.',
        ),
        this.mail.button('Open StockVirtue', app),
        this.mail.note(
          'StockVirtue is for practice: every trade uses virtual money, never real money.',
        ),
      ].join(''),
      bodyText: `${name ? `Hi ${name},` : 'Hello,'}\n\nYour StockVirtue account is ready, but your profile still needs ${missing}.\n\nOpen the app (${app}): it asks for them straight away, and it takes under a minute.\n\nStockVirtue is for practice: every trade uses virtual money, never real money.`,
    });
  }
}

/** Works the console's reminder sends (worker only). */
@Processor(QUEUES.signupReminders)
export class SignupRemindersProcessor extends WorkerHost {
  private readonly logger = new Logger(SignupRemindersProcessor.name);

  constructor(private readonly reminders: SignupRemindersService) {
    super();
  }

  async process(job: Job<SignupReminderJob>): Promise<SignupReminderResult> {
    const result = await this.reminders.run(job.id ?? job.name, job.data, (r) =>
      job.updateProgress({ ...r }),
    );
    this.logger.log(
      `signup-reminders ${job.data.stage}: ${result.sent} sent, ${result.skipped} skipped, ${result.failed} failed`,
    );
    if (result.failed > 0 && result.sent === 0) {
      // Nothing went out (the mail queue is down?): fail, so BullMQ retries.
      throw new Error(`No reminder could be queued (${result.failed} failed).`);
    }
    return result;
  }
}
