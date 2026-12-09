import { createHmac } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Organizer, StaffChallengeStatus } from '@prisma/client';
import {
  generateOtp,
  hashCode,
  verifyCode,
} from '../admin/admin-shield.crypto';
import { hashPassword, verifyPassword } from '../common/password';
import { enforceRateLimit } from '../common/rate-limit';
import { AppConfig, NewsroomConfig } from '../config/configuration';
import { escapeHtml, MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import {
  maskEmail,
  newOpaqueToken,
  normalizeEmail,
  sha256Hex,
} from '../staff/staff-crypto';
import type { ClientInfo } from '../staff/staff-request';
import { ORG_TYPE_LABELS, type OrganizerApplyDto } from './organizer.dto';

const MAX_CODE_ATTEMPTS = 5;
const MAX_CODE_RESENDS = 3;
/// Older sessions beyond this are signed out when a new one starts.
const MAX_ACTIVE_SESSIONS = 5;
/// lastSeenAt is written at most this often, not on every request.
const TOUCH_EVERY_MS = 60_000;
/// The application form's email code.
const APPLY_CODE_TTL_SEC = 15 * 60;
/// The link in the approval email, and a reset link.
export const SETUP_LINK_TTL_MS = 7 * 24 * 3_600_000;
const RESET_LINK_TTL_MS = 60 * 60_000;

const INVALID_LOGIN = 'Incorrect email or password.';
const RESTART = 'This sign-in attempt is no longer valid. Sign in again.';
const SIGN_IN = 'Sign in to the organizer portal to continue.';
const IDLE = 'You were signed out after a period of inactivity. Sign in again.';
const EXPIRED = 'Your session has ended. Sign in again.';
const SUSPENDED =
  'Your organizer access is suspended. Write to us if you think this is a mistake.';
const LINK_BAD =
  'This link has expired or was already used. Ask for a new one from the sign-in page.';
const APPLY_CODE_BAD =
  "That code isn't right or has expired. Ask for a new one.";

/** Why a session can't be used: sent as `code` so the portal signs out. */
export type OrganizerSessionEnd =
  | 'organizer_session_required'
  | 'organizer_session_expired'
  | 'organizer_session_idle'
  | 'organizer_session_revoked'
  | 'organizer_suspended';

function sessionEnded(
  code: OrganizerSessionEnd,
  message: string,
  forbidden = false,
): UnauthorizedException | ForbiddenException {
  const body = { message, code };
  return forbidden
    ? new ForbiddenException(body)
    : new UnauthorizedException(body);
}

/** The signed-in organizer, attached to the request by OrganizerAuthGuard. */
export interface OrganizerPrincipal {
  sessionId: string;
  organizerId: string;
  email: string;
  orgName: string;
  ip: string | null;
  userAgent: string | null;
}

/** HMAC key for the organizer codes, apart from the newsroom's. */
function organizerCodeSecret(configured: string, jwtSecret: string): string {
  return createHmac('sha256', configured || jwtSecret)
    .update('stockvirtue:organizer:code:v1')
    .digest('hex');
}

/**
 * The organizer portal's accounts (stockvirtue.com/organizer): the
 * application with its email code, sign-in (password, then an emailed code
 * every time), sessions, and the one-time link to choose a password. Session
 * lengths and the code's lifetime are the newsroom portal's settings.
 */
@Injectable()
export class OrganizerAuthService {
  private readonly logger = new Logger(OrganizerAuthService.name);
  private readonly cfg: NewsroomConfig;
  private readonly codeSecret: string;
  private readonly siteUrl: string;
  private readonly teamEmail: string;
  private readonly consoleUrl: string;
  /// Checked when the email is unknown, so timing can't tell them apart.
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly mail: MailService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.cfg = config.get('newsroom', { infer: true });
    this.codeSecret = organizerCodeSecret(
      this.cfg.staffAuthSecret,
      config.get('jwt', { infer: true }).accessSecret,
    );
    const site = config.get('site', { infer: true });
    this.siteUrl = site.publicUrl.replace(/\/+$/, '');
    this.teamEmail = site.contactTo;
    this.consoleUrl = config
      .get('storage', { infer: true })
      .publicBaseUrl.replace(/\/media$/, '');
  }

  get idleTimeoutMinutes(): number {
    return this.cfg.sessionIdleMinutes;
  }

  // ── Applying ────────────────────────────────────────────────────────

  /** Emails the code that confirms the applicant's address. */
  async sendApplyCode(rawEmail: string, client: ClientInfo) {
    const email = normalizeEmail(rawEmail);
    await enforceRateLimit(
      this.redis.client,
      `org:apply:ip:${client.ip ?? 'unknown'}`,
      10,
      15 * 60,
      'Too many codes requested. Try again in a few minutes.',
    );
    await enforceRateLimit(
      this.redis.client,
      `org:apply:email:${email}`,
      3,
      15 * 60,
      'A code was sent a moment ago. Check your inbox, or try again in a few minutes.',
    );
    const code = generateOtp();
    await this.redis.client.set(
      this.applyKey(email),
      hashCode(code, this.codeSecret),
      'EX',
      APPLY_CODE_TTL_SEC,
    );
    await this.redis.client.del(this.applyTriesKey(email));
    try {
      await this.mail.sendOrganizerCode(
        email,
        code,
        APPLY_CODE_TTL_SEC,
        'apply',
      );
    } catch (err) {
      this.logger.error(
        `Organizer application code email failed: ${(err as Error).message}`,
      );
      throw new ServiceUnavailableException(
        "We couldn't email the code. Try again in a minute.",
      );
    }
    return { sentTo: maskEmail(email), expiresInSeconds: APPLY_CODE_TTL_SEC };
  }

  /**
   * An application, with the emailed code. A new email is a new
   * application; one waiting for review is updated; a rejected one is sent
   * again. Approved or suspended emails can't apply.
   */
  async apply(dto: OrganizerApplyDto, client: ClientInfo) {
    const email = normalizeEmail(dto.email);
    await enforceRateLimit(
      this.redis.client,
      `org:apply:submit:ip:${client.ip ?? 'unknown'}`,
      20,
      15 * 60,
      'Too many attempts. Try again in a few minutes.',
    );
    await this.consumeApplyCode(email, dto.code);

    const details = {
      orgName: dto.orgName.trim(),
      orgType: dto.orgType,
      contactName: dto.contactName.trim(),
      contactRole: dto.contactRole?.trim() || null,
      phone: dto.phone?.trim() || null,
      website: normalizeWebsite(dto.website),
      city: dto.city?.trim() || null,
      expectedParticipants: dto.expectedParticipants ?? null,
      about: dto.about.trim(),
    };
    const existing = await this.prisma.organizer.findUnique({
      where: { email },
      select: { id: true, status: true },
    });
    if (existing?.status === 'APPROVED') {
      throw new BadRequestException(
        'This email already has organizer access. Sign in instead.',
      );
    }
    if (existing?.status === 'SUSPENDED') {
      throw new ForbiddenException(SUSPENDED);
    }
    const now = new Date();
    const organizer = existing
      ? await this.prisma.organizer.update({
          where: { id: existing.id },
          data: {
            ...details,
            status: 'PENDING',
            ...(existing.status === 'REJECTED'
              ? {
                  appliedAt: now,
                  decisionNote: null,
                  reviewedAt: null,
                  reviewedBy: null,
                }
              : {}),
          },
        })
      : await this.prisma.organizer.create({ data: { email, ...details } });
    const resubmitted = existing?.status === 'REJECTED';
    const updated = existing?.status === 'PENDING';
    void this.sendApplicationEmails(organizer, { updated, resubmitted }).catch(
      (err: Error) =>
        this.logger.warn(`Organizer application emails: ${err.message}`),
    );
    return { status: 'PENDING' as const, updated };
  }

  // ── Signing in: password, then an emailed code ───────────────────

  async login(rawEmail: string, password: string, client: ClientInfo) {
    const email = normalizeEmail(rawEmail);
    await enforceRateLimit(
      this.redis.client,
      `org:login:ip:${client.ip ?? 'unknown'}`,
      20,
      15 * 60,
      'Too many sign-in attempts. Try again in a few minutes.',
    );
    await enforceRateLimit(
      this.redis.client,
      `org:login:email:${email}`,
      8,
      15 * 60,
      'Too many sign-in attempts for this account. Try again in a few minutes.',
    );
    const organizer = await this.prisma.organizer.findUnique({
      where: { email },
    });
    const ok = organizer?.passwordHash
      ? await verifyPassword(password, organizer.passwordHash)
      : await this.burnPasswordCheck(password);
    if (!organizer || !ok) throw new UnauthorizedException(INVALID_LOGIN);
    this.assertCanSignIn(organizer);

    await this.prisma.organizerLoginChallenge.updateMany({
      where: {
        organizerId: organizer.id,
        status: StaffChallengeStatus.PENDING,
      },
      data: { status: StaffChallengeStatus.EXPIRED },
    });
    const code = generateOtp();
    const challenge = await this.prisma.organizerLoginChallenge.create({
      data: {
        organizerId: organizer.id,
        codeHash: hashCode(code, this.codeSecret),
        expiresAt: this.codeExpiry(),
        ip: client.ip,
        userAgent: client.userAgent,
      },
    });
    await this.sendLoginCode(challenge.id, email, code);
    return {
      challengeId: challenge.id,
      expiresAt: challenge.expiresAt,
      sentTo: maskEmail(email),
    };
  }

  async resend(challengeId: string, client: ClientInfo) {
    await enforceRateLimit(
      this.redis.client,
      `org:resend:ip:${client.ip ?? 'unknown'}`,
      10,
      15 * 60,
      'Too many codes requested. Try again in a few minutes.',
    );
    const challenge = await this.prisma.organizerLoginChallenge.findUnique({
      where: { id: challengeId },
      include: { organizer: { select: { email: true } } },
    });
    if (!challenge || challenge.status !== StaffChallengeStatus.PENDING) {
      throw new BadRequestException(RESTART);
    }
    if (challenge.resends >= MAX_CODE_RESENDS) {
      throw new BadRequestException(
        'Too many codes requested for this sign-in. Sign in again.',
      );
    }
    const code = generateOtp();
    const updated = await this.prisma.organizerLoginChallenge.update({
      where: { id: challenge.id },
      data: {
        codeHash: hashCode(code, this.codeSecret),
        attempts: 0,
        resends: { increment: 1 },
        expiresAt: this.codeExpiry(),
      },
    });
    await this.sendLoginCode(challenge.id, challenge.organizer.email, code);
    return {
      expiresAt: updated.expiresAt,
      sentTo: maskEmail(challenge.organizer.email),
    };
  }

  async verify(challengeId: string, code: string, client: ClientInfo) {
    await enforceRateLimit(
      this.redis.client,
      `org:verify:ip:${client.ip ?? 'unknown'}`,
      30,
      15 * 60,
      'Too many attempts. Try again in a few minutes.',
    );
    const challenge = await this.prisma.organizerLoginChallenge.findUnique({
      where: { id: challengeId },
      include: { organizer: true },
    });
    if (!challenge || challenge.status !== StaffChallengeStatus.PENDING) {
      throw new BadRequestException(RESTART);
    }
    if (challenge.expiresAt.getTime() <= Date.now()) {
      await this.prisma.organizerLoginChallenge.update({
        where: { id: challenge.id },
        data: { status: StaffChallengeStatus.EXPIRED },
      });
      throw new BadRequestException(
        'This code has expired. Sign in again to get a new one.',
      );
    }
    if (!verifyCode(code, challenge.codeHash, this.codeSecret)) {
      const attempts = challenge.attempts + 1;
      const failed = attempts >= MAX_CODE_ATTEMPTS;
      await this.prisma.organizerLoginChallenge.update({
        where: { id: challenge.id },
        data: {
          attempts,
          status: failed
            ? StaffChallengeStatus.FAILED
            : StaffChallengeStatus.PENDING,
        },
      });
      if (failed) {
        throw new BadRequestException(
          'Too many wrong codes. Sign in again to get a new one.',
        );
      }
      const left = MAX_CODE_ATTEMPTS - attempts;
      throw new BadRequestException(
        `That code isn't right. ${left} attempt${left === 1 ? '' : 's'} left.`,
      );
    }
    // Access may have been withdrawn between the two steps.
    this.assertCanSignIn(challenge.organizer);

    const token = newOpaqueToken();
    const now = new Date();
    const session = await this.prisma.$transaction(async (tx) => {
      // One code opens one session, even if two requests race with it.
      const claimed = await tx.organizerLoginChallenge.updateMany({
        where: { id: challenge.id, status: StaffChallengeStatus.PENDING },
        data: { status: StaffChallengeStatus.VERIFIED, verifiedAt: now },
      });
      if (claimed.count !== 1) throw new BadRequestException(RESTART);
      const created = await tx.organizerSession.create({
        data: {
          organizerId: challenge.organizerId,
          tokenHash: sha256Hex(token),
          ip: client.ip,
          userAgent: client.userAgent,
          expiresAt: new Date(
            now.getTime() + this.cfg.sessionMaxHours * 3_600_000,
          ),
        },
      });
      await tx.organizer.update({
        where: { id: challenge.organizerId },
        data: { lastLoginAt: now },
      });
      return created;
    });
    await this.trimSessions(challenge.organizerId);
    return {
      token,
      expiresAt: session.expiresAt,
      idleTimeoutMinutes: this.cfg.sessionIdleMinutes,
      organizer: this.view(challenge.organizer),
    };
  }

  /** The session behind a token (OrganizerAuthGuard). */
  async authenticate(
    token: string,
    client: ClientInfo,
  ): Promise<OrganizerPrincipal> {
    if (!token || token.length > 200) {
      throw sessionEnded('organizer_session_required', SIGN_IN);
    }
    const session = await this.prisma.organizerSession.findUnique({
      where: { tokenHash: sha256Hex(token) },
      include: {
        organizer: {
          select: { id: true, email: true, orgName: true, status: true },
        },
      },
    });
    if (!session) throw sessionEnded('organizer_session_required', SIGN_IN);
    if (session.revokedAt) throw this.revokedError(session.revokedReason);
    const now = Date.now();
    if (session.expiresAt.getTime() <= now) {
      await this.revoke(session.id, 'expired');
      throw sessionEnded('organizer_session_expired', EXPIRED);
    }
    if (
      session.lastSeenAt.getTime() + this.cfg.sessionIdleMinutes * 60_000 <=
      now
    ) {
      await this.revoke(session.id, 'idle');
      throw sessionEnded('organizer_session_idle', IDLE);
    }
    if (session.organizer.status !== 'APPROVED') {
      await this.revoke(session.id, 'suspended');
      throw sessionEnded('organizer_suspended', SUSPENDED, true);
    }
    if (now - session.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
      await this.prisma.organizerSession.update({
        where: { id: session.id },
        data: { lastSeenAt: new Date(now) },
      });
    }
    return {
      sessionId: session.id,
      organizerId: session.organizer.id,
      email: session.organizer.email,
      orgName: session.organizer.orgName,
      ip: client.ip,
      userAgent: client.userAgent,
    };
  }

  async me(principal: OrganizerPrincipal) {
    const organizer = await this.prisma.organizer.findUnique({
      where: { id: principal.organizerId },
    });
    if (!organizer) throw sessionEnded('organizer_session_required', SIGN_IN);
    return this.view(organizer);
  }

  async logout(principal: OrganizerPrincipal): Promise<void> {
    await this.revoke(principal.sessionId, 'logout');
  }

  /** Signs an organizer out everywhere (suspension, password change). */
  async revokeAll(organizerId: string, reason: string): Promise<void> {
    await this.prisma.organizerSession.updateMany({
      where: { organizerId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  // ── Choosing a password: the one-time link ───────────────────────

  /**
   * A new one-time link to choose a password (any earlier one stops
   * working). Returned for the email; only its digest is stored.
   */
  async issuePasswordLink(
    organizerId: string,
    ttlMs = SETUP_LINK_TTL_MS,
  ): Promise<{ url: string; expiresAt: Date }> {
    const token = newOpaqueToken();
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.prisma.organizer.update({
      where: { id: organizerId },
      data: {
        passwordTokenHash: sha256Hex(token),
        passwordTokenExpiresAt: expiresAt,
      },
    });
    return {
      url: `${this.siteUrl}/organizer/set-password?token=${encodeURIComponent(token)}`,
      expiresAt,
    };
  }

  /**
   * "Forgot password": emails a link to choose a new one. The same answer
   * whether or not the email belongs to an approved organizer.
   */
  async requestPasswordReset(rawEmail: string, client: ClientInfo) {
    const email = normalizeEmail(rawEmail);
    await enforceRateLimit(
      this.redis.client,
      `org:pwreset:ip:${client.ip ?? 'unknown'}`,
      10,
      15 * 60,
      'Too many requests. Try again in a few minutes.',
    );
    await enforceRateLimit(
      this.redis.client,
      `org:pwreset:email:${email}`,
      3,
      15 * 60,
      'A link was sent a moment ago. Check your inbox, or try again in a few minutes.',
    );
    const organizer = await this.prisma.organizer.findUnique({
      where: { email },
      select: { id: true, status: true, orgName: true, passwordHash: true },
    });
    if (organizer?.status === 'APPROVED') {
      // Never chose a password: the approval link again, for as long.
      const ttl = organizer.passwordHash
        ? RESET_LINK_TTL_MS
        : SETUP_LINK_TTL_MS;
      const link = await this.issuePasswordLink(organizer.id, ttl);
      void this.mail
        .sendOrganizerPasswordLink(email, {
          orgName: organizer.orgName,
          url: link.url,
          expiresAt: link.expiresAt,
          purpose: organizer.passwordHash ? 'reset' : 'approved',
        })
        .catch((err: Error) =>
          this.logger.error(`Organizer reset email failed: ${err.message}`),
        );
    }
    return {
      message:
        "If that email belongs to an approved organizer, we've sent it a link to choose a new password.",
    };
  }

  /** What the set-password page shows for a link (or that it's dead). */
  async checkPasswordLink(token: string) {
    const organizer = await this.byPasswordToken(token);
    return {
      email: organizer.email,
      orgName: organizer.orgName,
      purpose: organizer.passwordHash ? ('reset' as const) : ('setup' as const),
    };
  }

  /** Sets the password with a link. Every session ends. */
  async setPassword(token: string, password: string, client: ClientInfo) {
    await enforceRateLimit(
      this.redis.client,
      `org:setpw:ip:${client.ip ?? 'unknown'}`,
      20,
      15 * 60,
      'Too many attempts. Try again in a few minutes.',
    );
    const organizer = await this.byPasswordToken(token);
    const passwordHash = await hashPassword(password);
    // One use only, even when two requests race with the same link.
    const used = await this.prisma.organizer.updateMany({
      where: { id: organizer.id, passwordTokenHash: sha256Hex(token) },
      data: {
        passwordHash,
        passwordTokenHash: null,
        passwordTokenExpiresAt: null,
      },
    });
    if (used.count !== 1) throw new BadRequestException(LINK_BAD);
    await this.revokeAll(organizer.id, 'password_changed');
    return { email: organizer.email };
  }

  // ── Internals ───────────────────────────────────────────────────────

  private async byPasswordToken(token: string): Promise<Organizer> {
    const organizer = await this.prisma.organizer.findUnique({
      where: { passwordTokenHash: sha256Hex(token) },
    });
    if (
      !organizer ||
      !organizer.passwordTokenExpiresAt ||
      organizer.passwordTokenExpiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException(LINK_BAD);
    }
    if (organizer.status !== 'APPROVED') {
      throw new ForbiddenException(SUSPENDED);
    }
    return organizer;
  }

  private assertCanSignIn(organizer: Organizer): void {
    switch (organizer.status) {
      case 'APPROVED':
        return;
      case 'SUSPENDED':
        throw new ForbiddenException(SUSPENDED);
      default:
        // Pending and rejected applicants have no password yet.
        throw new UnauthorizedException(INVALID_LOGIN);
    }
  }

  private async consumeApplyCode(email: string, code: string): Promise<void> {
    const stored = await this.redis.client.get(this.applyKey(email));
    if (!stored) throw new BadRequestException(APPLY_CODE_BAD);
    const tries = await this.redis.client.incr(this.applyTriesKey(email));
    if (tries === 1) {
      await this.redis.client.expire(
        this.applyTriesKey(email),
        APPLY_CODE_TTL_SEC,
      );
    }
    if (tries > MAX_CODE_ATTEMPTS) {
      await this.redis.client.del(
        this.applyKey(email),
        this.applyTriesKey(email),
      );
      throw new BadRequestException('Too many wrong codes. Ask for a new one.');
    }
    if (!verifyCode(code, stored, this.codeSecret)) {
      throw new BadRequestException(APPLY_CODE_BAD);
    }
    if ((await this.redis.client.del(this.applyKey(email))) !== 1) {
      throw new BadRequestException(APPLY_CODE_BAD);
    }
    await this.redis.client.del(this.applyTriesKey(email));
  }

  /** Tells the applicant we have it, and the team there's one to review. */
  private async sendApplicationEmails(
    o: Organizer,
    how: { updated: boolean; resubmitted: boolean },
  ): Promise<void> {
    const type =
      ORG_TYPE_LABELS[o.orgType as keyof typeof ORG_TYPE_LABELS] ?? o.orgType;
    await this.mail.notify(
      o.email,
      how.updated
        ? 'We updated your StockVirtue organizer application'
        : 'We received your StockVirtue organizer application',
      how.updated ? 'Application updated' : 'Application received',
      [
        this.mail.para(
          `Thank you, ${escapeHtml(o.contactName)}. ${how.updated ? 'Your application now has the details you just sent.' : `We have your application to host trading tournaments for <b>${escapeHtml(o.orgName)}</b>.`}`,
        ),
        this.mail.para(
          'Our team reviews applications within a few working days. Once you’re approved, we’ll email you a link to choose your password for the organizer portal.',
        ),
      ].join(''),
      `Thank you, ${o.contactName}. We have your application to host trading tournaments for ${o.orgName}. Once approved, we'll email you a link to choose your password.`,
      { kind: 'organizer-application' },
    );
    const reviewUrl = `${this.consoleUrl}/admin/organizers/${o.id}`;
    await this.mail.notify(
      this.teamEmail,
      `${how.resubmitted ? 'Organizer application sent again' : how.updated ? 'Organizer application updated' : 'New organizer application'}: ${o.orgName}`,
      'Organizer application to review',
      [
        this.mail.para(
          `<b>${escapeHtml(o.orgName)}</b> (${escapeHtml(type)}) wants to host tournaments.`,
        ),
        this.mail.detailTable([
          {
            label: 'Contact',
            value: `${o.contactName}${o.contactRole ? `, ${o.contactRole}` : ''}`,
          },
          { label: 'Email', value: o.email },
          ...(o.phone ? [{ label: 'Phone', value: o.phone }] : []),
          ...(o.website ? [{ label: 'Website', value: o.website }] : []),
          ...(o.expectedParticipants
            ? [{ label: 'Participants', value: String(o.expectedParticipants) }]
            : []),
        ]),
        this.mail.button('Review it in the admin console', reviewUrl),
      ].join(''),
      `${o.orgName} (${type}) applied to host tournaments. Contact: ${o.contactName}, ${o.email}. Review: ${reviewUrl}`,
      { kind: 'organizer-alert' },
    );
  }

  private async sendLoginCode(
    challengeId: string,
    email: string,
    code: string,
  ) {
    try {
      await this.mail.sendOrganizerCode(
        email,
        code,
        this.cfg.loginCodeTtlSeconds,
        'login',
      );
    } catch (err) {
      this.logger.error(
        `Organizer sign-in code email failed: ${(err as Error).message}`,
      );
      await this.prisma.organizerLoginChallenge.update({
        where: { id: challengeId },
        data: { status: StaffChallengeStatus.EXPIRED },
      });
      throw new ServiceUnavailableException(
        "We couldn't email your sign-in code. Try again in a minute.",
      );
    }
  }

  private revokedError(reason: string | null) {
    switch (reason) {
      case 'suspended':
        return sessionEnded('organizer_suspended', SUSPENDED, true);
      case 'idle':
        return sessionEnded('organizer_session_idle', IDLE);
      case 'expired':
        return sessionEnded('organizer_session_expired', EXPIRED);
      case 'password_changed':
      case 'session_limit':
        return sessionEnded(
          'organizer_session_revoked',
          'This session was signed out (a new password, or a sign-in on another device). Sign in again.',
        );
      default:
        return sessionEnded('organizer_session_required', SIGN_IN);
    }
  }

  private codeExpiry(): Date {
    return new Date(Date.now() + this.cfg.loginCodeTtlSeconds * 1000);
  }

  private async revoke(sessionId: string, reason: string): Promise<void> {
    await this.prisma.organizerSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  private async trimSessions(organizerId: string): Promise<void> {
    const extra = await this.prisma.organizerSession.findMany({
      where: { organizerId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      skip: MAX_ACTIVE_SESSIONS,
      select: { id: true },
    });
    if (extra.length === 0) return;
    await this.prisma.organizerSession.updateMany({
      where: { id: { in: extra.map((s) => s.id) } },
      data: { revokedAt: new Date(), revokedReason: 'session_limit' },
    });
  }

  private burnPasswordCheck(password: string): Promise<boolean> {
    this.dummyHash ??= hashPassword('stockvirtue-timing-equaliser');
    return this.dummyHash
      .then((h) => verifyPassword(password, h))
      .then(() => false);
  }

  private applyKey(email: string): string {
    return `org:apply:code:${email}`;
  }

  private applyTriesKey(email: string): string {
    return `org:apply:tries:${email}`;
  }

  /** The organizer as the portal shows them (never the password fields). */
  view(o: Organizer) {
    return {
      id: o.id,
      email: o.email,
      status: o.status,
      orgName: o.orgName,
      orgType: o.orgType,
      contactName: o.contactName,
      contactRole: o.contactRole,
      phone: o.phone,
      website: o.website,
      city: o.city,
      maxActiveTournaments: o.maxActiveTournaments,
      maxParticipants: o.maxParticipants,
      lastLoginAt: o.lastLoginAt,
    };
  }
}

/** "iimnagpur.ac.in" → "https://iimnagpur.ac.in"; empty → null. */
function normalizeWebsite(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}
