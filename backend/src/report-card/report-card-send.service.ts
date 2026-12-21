import { Inject, Injectable, Logger } from '@nestjs/common';
import { istDate, istMinutes, weekdayOf } from '../common/market-calendar';
import { FEATURE_WEEKLY_REPORT } from '../feature-flags/feature-flags.service';
import { MailService } from '../mail/mail.service';
import { HolidaysService } from '../market/holidays.service';
import { PrismaService } from '../prisma/prisma.service';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { RedisService } from '../redis/redis.service';
import {
  SUMMARY_NOTIFIER,
  SummaryNotifier,
} from '../trade-summary/trade-summary.in-app';
import { isTransient } from '../trade-summary/trade-summary.service';
import { dueWeek, ReportWeek } from './report-card.math';
import { ReportCardService } from './report-card.service';
import {
  REPORT_CARD_KIND,
  renderReportCard,
  reportCardNote,
} from './report-card.text';

/** People per round, and the rest after it: the server has one processor
 *  for everything, and nobody waits for a card. */
const PEOPLE = 50;
const REST_MS = 2_000;
/** A card later than this is of no use: the next one is nearer. */
const LATE_MS = 3 * 24 * 60 * 60_000;
/** No push after 9 PM: the card is in the inbox in the morning. */
const QUIET_FROM = 21 * 60;
/** An email's id stays taken this long, after it was sent and removed. */
const DEDUPE_MS = 4 * 24 * 60 * 60_000;

/** The newest week sent, by its Saturday. */
const LAST_WEEK_KEY = 'report-card:last-week';
const LAST_WEEK_TTL_SECONDS = 60 * 24 * 60 * 60;

export interface SendReport {
  /** Why nothing was sent, when the job had no reason to run. */
  skipped?: string;
  week?: string;
  /** People looked at (they traded in the week), and what went out. */
  people: number;
  cards: number;
  emails: number;
  failed: number;
}

/** Remembers how far a send got, so a retry goes on from there. */
export interface SendProgress {
  after: string;
  save: (after: string) => Promise<unknown>;
}

interface Person {
  id: string;
  email: string | null;
  name: string | null;
  inApp: boolean;
}

/**
 * Sends the weekly report card, from 9:30 IST on Saturday (or on Sunday when
 * markets trade that Saturday), to everyone who closed a trade in the week:
 * in the inbox with a push, unless they turned it off, and by email if they
 * turned that on. The worker works through people in rounds of fifty with a
 * rest in between. Nobody gets a card twice: the inbox item and the email
 * each have the person and the week in their key.
 */
@Injectable()
export class ReportCardSendService {
  private readonly logger = new Logger(ReportCardSendService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly holidays: HolidaysService,
    private readonly reports: ReportCardService,
    private readonly gate: NoticeGateService,
    private readonly mail: MailService,
    private readonly redis: RedisService,
    @Inject(SUMMARY_NOTIFIER) private readonly notifications: SummaryNotifier,
  ) {}

  async run(
    progress: SendProgress,
    now = Date.now(),
    restMs = REST_MS,
  ): Promise<SendReport> {
    const week = dueWeek(this.holidays.calendar(), now);
    if (now - week.sendAt > LATE_MS) return none('no card is due');
    if ((await this.lastWeek()) >= week.id) return none('already sent');
    const flag = await this.prisma.featureFlag.findUnique({
      where: { key: FEATURE_WEEKLY_REPORT },
    });
    if (flag && !flag.enabled) return none('switched off');

    const push = isPushTime(now);
    const report: SendReport = {
      week: week.id,
      people: 0,
      cards: 0,
      emails: 0,
      failed: 0,
    };
    let after = progress.after;
    for (;;) {
      const people = await this.people(week, after);
      for (const person of people) await this.send(person, week, push, report);
      report.people += people.length;
      if (people.length > 0) {
        after = people[people.length - 1].id;
        await progress.save(after);
      }
      if (people.length < PEOPLE) break;
      await new Promise((resolve) => setTimeout(resolve, restMs));
    }
    await this.redis.client.set(
      LAST_WEEK_KEY,
      week.id,
      'EX',
      LAST_WEEK_TTL_SECONDS,
    );
    return report;
  }

  /** The next round: those who traded in the week and want the card. */
  private people(week: ReportWeek, after: string): Promise<Person[]> {
    return this.prisma.$queryRaw<Person[]>`
      SELECT u.id, u."displayName" AS name, u."weeklyReportInApp" AS "inApp",
             CASE WHEN u."weeklyReportEmail" THEN u."emailAlias" END AS email
        FROM users u
       WHERE u.status = 'ACTIVE' AND u."accountOfId" IS NULL
         ${this.gate.audienceClause()}
         AND (u."weeklyReportInApp"
              OR (u."weeklyReportEmail" AND u."emailAlias" IS NOT NULL))
         AND u.id > ${after}
         AND EXISTS (
           SELECT 1 FROM orders o
            WHERE o."userId" = u.id AND o.status = 'FILLED'
              AND o."filledAt" >= ${new Date(week.start)}
              AND o."filledAt" < ${new Date(week.end)})
       ORDER BY u.id
       LIMIT ${PEOPLE}`;
  }

  /**
   * One person's card. One that can't be worked out or sent is logged and
   * left, so it never holds up the rest, unless the database or Redis can't
   * be reached: then the job stops, and its retry goes on from this round.
   */
  private async send(
    person: Person,
    week: ReportWeek,
    push: boolean,
    report: SendReport,
  ): Promise<void> {
    try {
      const cards = await this.reports.cards(person.id, week);
      // Orders that only opened positions have nothing to report yet.
      if (cards.card.trades === 0) return;
      const key = `${REPORT_CARD_KIND}:${person.id}:${week.id}`;
      if (person.inApp) {
        const note = await this.notifications.createOnce(person.id, key, {
          kind: REPORT_CARD_KIND,
          ...reportCardNote(week, cards.card),
          push,
        });
        if (note) report.cards++;
      }
      if (person.email) {
        await this.mail.enqueue(
          'bulk',
          renderReportCard(
            this.mail,
            { to: person.email, name: person.name },
            week,
            cards,
          ),
          {
            kind: REPORT_CARD_KIND,
            jobId: key,
            dedupe: { id: key, ttlMs: DEDUPE_MS },
            // Behind invitations and notices, as the daily summary is.
            priority: 10,
            directFallback: false,
          },
        );
        report.emails++;
      }
    } catch (err) {
      if (isTransient(err)) throw err;
      report.failed++;
      this.logger.warn(
        `Report card ${week.id} for ${person.id} failed: ${(err as Error).message}`,
      );
    }
  }

  private async lastWeek(): Promise<string> {
    return (await this.redis.client.get(LAST_WEEK_KEY)) ?? '';
  }
}

/** On the weekend and before the evening; a card sent later comes quietly. */
export function isPushTime(at: number): boolean {
  const day = weekdayOf(istDate(at));
  return (day === 6 || day === 0) && istMinutes(at) < QUIET_FROM;
}

const none = (skipped: string): SendReport => ({
  skipped,
  people: 0,
  cards: 0,
  emails: 0,
  failed: 0,
});
