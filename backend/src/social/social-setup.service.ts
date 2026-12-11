import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { SecretBoxService, SecretUnreadableError } from '../common/secret-box';
import { AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import type { LinkedInApp } from './networks/linkedin';
import type { MetaApp } from './networks/meta';
import type { ThreadsApp } from './networks/threads';
import type { XApp } from './networks/x';
import {
  AppKey,
  ConnectSlug,
  connectRedirectUri,
  emptySetup,
  readSetup,
  SOCIAL_SETUP_KEY,
  SocialSetup,
} from './social-config';
import { SocialSetupDto } from './social.dto';

/** The apps as the clients take them, secrets opened. */
export interface OpenedApps {
  x: XApp;
  meta: MetaApp;
  threads: ThreadsApp;
  linkedin: LinkedInApp;
}

const APP_NAMES: Record<AppKey, string> = {
  x: 'X',
  meta: 'Meta (Facebook and Instagram)',
  threads: 'Threads',
  linkedin: 'LinkedIn',
};

/** Where each network sends people back after signing in, per app. */
const SLUGS_FOR_APP: Record<AppKey, ConnectSlug[]> = {
  x: ['x'],
  meta: ['facebook'],
  threads: ['threads'],
  linkedin: ['linkedin'],
};

export interface SocialAppView {
  /** Its id is saved and its secret can be opened: accounts can connect. */
  ready: boolean;
  id: string;
  hasSecret: boolean;
  /** The saved secret can't be read (the encryption key changed): enter it again. */
  secretProblem: string | null;
  /** Register exactly these with the app. */
  redirectUris: string[];
}

export interface SocialSetupView {
  version: number;
  updatedAt: Date | null;
  utm: boolean;
  siteUrl: string;
  apps: {
    x: SocialAppView;
    meta: SocialAppView & { configId: string; instagram: boolean };
    threads: SocialAppView;
    linkedin: SocialAppView & { organizations: boolean };
  };
}

/**
 * The networks' developer apps the newsroom signs in through, kept in one
 * site_config row with their secrets sealed (social-app), and whether story
 * links carry analytics tags. Set by Super Admins (social.manage).
 */
@Injectable()
export class SocialSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly audit: AuditService,
  ) {}

  /** The public website's address, which story links and sign-in returns use. */
  siteUrl(): string {
    return this.config
      .get('site', { infer: true })
      .publicUrl.replace(/\/+$/, '');
  }

  redirectUri(slug: ConnectSlug): string {
    return connectRedirectUri(this.siteUrl(), slug);
  }

  async current(): Promise<{
    setup: SocialSetup;
    version: number;
    updatedAt: Date | null;
  }> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: SOCIAL_SETUP_KEY },
    });
    return row
      ? {
          setup: readSetup(row.value),
          version: row.version,
          updatedAt: row.updatedAt,
        }
      : { setup: emptySetup(), version: 0, updatedAt: null };
  }

  /** Whether story links carry utm_source=<network>&utm_medium=social. */
  async utm(): Promise<boolean> {
    return (await this.current()).setup.utm;
  }

  async view(): Promise<SocialSetupView> {
    const { setup, version, updatedAt } = await this.current();
    const app = (key: AppKey, id: string, secret: string): SocialAppView => {
      const problem = secret ? this.secretProblem(secret) : null;
      return {
        ready: !!id && !!secret && !problem,
        id,
        hasSecret: !!secret,
        secretProblem: problem,
        redirectUris: SLUGS_FOR_APP[key].map((s) => this.redirectUri(s)),
      };
    };
    return {
      version,
      updatedAt,
      utm: setup.utm,
      siteUrl: this.siteUrl(),
      apps: {
        x: app('x', setup.x.clientId, setup.x.clientSecret),
        meta: {
          ...app('meta', setup.meta.appId, setup.meta.appSecret),
          configId: setup.meta.configId,
          instagram: setup.meta.instagram,
        },
        threads: app('threads', setup.threads.appId, setup.threads.appSecret),
        linkedin: {
          ...app(
            'linkedin',
            setup.linkedin.clientId,
            setup.linkedin.clientSecret,
          ),
          organizations: setup.linkedin.organizations,
        },
      },
    };
  }

  /** An app with its secret opened, or a 400 saying what to set up first. */
  async app<K extends AppKey>(key: K): Promise<OpenedApps[K]> {
    const { setup } = await this.current();
    const open = (id: string, sealed: string) => {
      if (!id || !sealed) {
        throw new BadRequestException(
          `Add the ${APP_NAMES[key]} developer app first (Social media › Developer apps).`,
        );
      }
      try {
        return this.secrets.open(sealed, 'social-app');
      } catch (err) {
        if (err instanceof SecretUnreadableError) {
          throw new BadRequestException(
            `The ${APP_NAMES[key]} app secret can’t be read: enter it again under Developer apps.`,
          );
        }
        throw err;
      }
    };
    const apps = {
      x: () => ({
        clientId: setup.x.clientId,
        clientSecret: open(setup.x.clientId, setup.x.clientSecret),
      }),
      meta: () => ({
        appId: setup.meta.appId,
        appSecret: open(setup.meta.appId, setup.meta.appSecret),
        configId: setup.meta.configId,
        instagram: setup.meta.instagram,
      }),
      threads: () => ({
        appId: setup.threads.appId,
        appSecret: open(setup.threads.appId, setup.threads.appSecret),
      }),
      linkedin: () => ({
        clientId: setup.linkedin.clientId,
        clientSecret: open(
          setup.linkedin.clientId,
          setup.linkedin.clientSecret,
        ),
        organizations: setup.linkedin.organizations,
      }),
    } satisfies { [P in AppKey]: () => OpenedApps[P] };
    return apps[key]() as OpenedApps[K];
  }

  async save(
    actor: StaffPrincipal,
    dto: SocialSetupDto,
    client: ClientInfo,
  ): Promise<SocialSetupView> {
    const { setup: before, version } = await this.current();
    if (dto.version !== version) {
      throw new ConflictException(
        'Someone else changed the developer apps while you were editing. Reload the page and make your changes again.',
      );
    }
    const next: SocialSetup = structuredClone(before);
    const changed: string[] = [];
    const secretFor = (
      typed: string | undefined,
      saved: string,
      id: string,
    ) => {
      if (!id) return '';
      const t = typed?.trim();
      return t ? this.secrets.seal(t, 'social-app') : saved;
    };
    if (dto.x) {
      const id = dto.x.id.trim();
      next.x = {
        clientId: id,
        clientSecret: secretFor(dto.x.secret, before.x.clientSecret, id),
      };
      changed.push('x');
    }
    if (dto.meta) {
      const id = dto.meta.id.trim();
      next.meta = {
        appId: id,
        appSecret: secretFor(dto.meta.secret, before.meta.appSecret, id),
        configId: id ? (dto.meta.configId ?? before.meta.configId).trim() : '',
        instagram: dto.meta.instagram ?? before.meta.instagram,
      };
      changed.push('meta');
    }
    if (dto.threads) {
      const id = dto.threads.id.trim();
      next.threads = {
        appId: id,
        appSecret: secretFor(dto.threads.secret, before.threads.appSecret, id),
      };
      changed.push('threads');
    }
    if (dto.linkedin) {
      const id = dto.linkedin.id.trim();
      next.linkedin = {
        clientId: id,
        clientSecret: secretFor(
          dto.linkedin.secret,
          before.linkedin.clientSecret,
          id,
        ),
        organizations:
          dto.linkedin.organizations ?? before.linkedin.organizations,
      };
      changed.push('linkedin');
    }
    if (dto.utm !== undefined) next.utm = dto.utm;

    const value = next as unknown as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      if (version === 0) {
        try {
          await tx.siteConfig.create({
            data: {
              key: SOCIAL_SETUP_KEY,
              value,
              version: 1,
              updatedById: actor.staffId,
            },
          });
        } catch (err) {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            throw new ConflictException(
              'Someone else changed the developer apps while you were editing. Reload the page and make your changes again.',
            );
          }
          throw err;
        }
      } else {
        const res = await tx.siteConfig.updateMany({
          where: { key: SOCIAL_SETUP_KEY, version },
          data: {
            value,
            version: { increment: 1 },
            updatedById: actor.staffId,
          },
        });
        if (res.count === 0) {
          throw new ConflictException(
            'Someone else changed the developer apps while you were editing. Reload the page and make your changes again.',
          );
        }
      }
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'social.setup.update',
          entityType: 'SiteConfig',
          entityId: SOCIAL_SETUP_KEY,
          before: this.auditable(before),
          after: this.auditable(next),
          meta: { apps: changed },
          ...client,
        },
        tx,
      );
    });
    return this.view();
  }

  /** The setup without its secrets, for the audit log. */
  private auditable(s: SocialSetup) {
    return {
      utm: s.utm,
      x: { clientId: s.x.clientId, secret: !!s.x.clientSecret },
      meta: {
        appId: s.meta.appId,
        secret: !!s.meta.appSecret,
        configId: s.meta.configId,
        instagram: s.meta.instagram,
      },
      threads: { appId: s.threads.appId, secret: !!s.threads.appSecret },
      linkedin: {
        clientId: s.linkedin.clientId,
        secret: !!s.linkedin.clientSecret,
        organizations: s.linkedin.organizations,
      },
    };
  }

  private secretProblem(sealed: string): string | null {
    try {
      this.secrets.open(sealed, 'social-app');
      return null;
    } catch (err) {
      return err instanceof SecretUnreadableError
        ? err.message
        : 'This secret can’t be read. Enter it again.';
    }
  }
}
