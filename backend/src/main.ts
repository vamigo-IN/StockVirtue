import { randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { urlencoded } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import {
  Logger,
  RequestMethod,
  ValidationPipe,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import helmet from 'helmet';
import compression from 'compression';
import { AppModule } from './app.module';
import { AppConfig } from './config/configuration';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { logLevels } from './common/log-levels';
import { logUnhandledRejections } from './common/process-guards';
import { MonitoringService } from './monitoring/monitoring.service';
import { recordRejections } from './monitoring/traffic.interceptor';
import { mediaFiles } from './storage/media-files';
import { StorageService } from './storage/storage.service';

// Render server-side dates/logs in IST (UTC+5:30) — the timezone this app's
// users and operators work in. Set before anything formats a date so the Nest
// Logger's timestamps and any locale formatting read IST. Storage stays UTC
// (Postgres timestamptz / toISOString), and time-sensitive business logic
// computes IST via explicit offsets (see common/market-hours.ts), so this only
// affects display + logging. An explicit TZ from the environment still wins.
process.env.TZ = process.env.TZ || 'Asia/Kolkata';

// One missed .catch() anywhere must not take every user's connection down:
// log it and keep serving (see process-guards.ts).
logUnhandledRejections('Process');

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: logLevels() });
  const logger = new Logger('Bootstrap');
  const config = app.get(ConfigService<AppConfig, true>);

  // Advisory (non-fatal): in production, a remote Redis that holds OTPs and
  // refresh-token hashes should be password-protected. We only warn — a
  // loopback-bound Redis without a password is a legitimate setup, and we must
  // never turn a config nuance into a boot outage.
  const redisCfg = config.get('redis', { infer: true });
  if (
    config.get('nodeEnv', { infer: true }) === 'production' &&
    !redisCfg.password &&
    !['localhost', '127.0.0.1', '::1'].includes(redisCfg.host)
  ) {
    logger.warn(
      `REDIS_PASSWORD is empty while REDIS_HOST="${redisCfg.host}" is non-loopback — Redis is unauthenticated. Set a password.`,
    );
  }

  // Article images (/media/...) from this server's disk or Cloudflare R2.
  // Ahead of helmet and compression: media-files.ts sets its own headers
  // (public, cacheable, shown on other sites), and images don't compress.
  app.use('/media', mediaFiles(app.get(StorageService)));

  // The Traffic page's view of requests turned down before a handler (a
  // guard, an unknown route): after /media, so image requests aren't
  // counted as traffic.
  app.use(recordRejections(app.get(MonitoringService)));

  // Helmet's default Content-Security-Policy blocks third-party scripts
  // and inline styles, which would break the admin dashboard's Tailwind
  // CDN + sidebar styling. The mobile API only ever returns JSON so the
  // CSP buys us nothing there either — turning it off keeps the rest of
  // helmet's hardening (HSTS, X-Frame-Options, no-sniff, etc.) without
  // the breakage.
  app.use(helmet({ contentSecurityPolicy: false }));

  // Content-Security-Policy for the admin panel (Admin Shield spec §23).
  //
  // helmet's global CSP stays off: the mobile API returns only JSON, where a
  // CSP buys nothing. The admin panel is different — it renders HTML that
  // interpolates data, so a missed escape there is executable. This is what
  // makes an XSS bug inert rather than exploitable.
  //
  // script-src deliberately omits 'unsafe-inline'. The panel's own inline
  // scripts (device fingerprint, mail-status poller) are authorised by a
  // per-request nonce injected below, so injected script — which cannot know
  // the nonce — will not run. style-src keeps 'unsafe-inline' because the
  // Tailwind CDN generates styles at runtime; injected CSS is a far smaller
  // problem than injected script.
  app.use('/admin', (req: Request, res: Response, next: NextFunction) => {
    const nonce = randomBytes(16).toString('base64');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        `script-src 'self' https://cdn.tailwindcss.com 'nonce-${nonce}'`,
        "style-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com",
        "img-src 'self' data:",
        "connect-src 'self'",
        "font-src 'self' data:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    // Stamp the nonce onto our own inline <script> tags. Done by wrapping send
    // — the same seam the CSRF field uses — so no view has to thread a nonce
    // through, and none can forget one. Tags carrying src= are left alone;
    // they are authorised by the host allowlist above.
    const original = res.send.bind(res);
    res.send = (body: unknown) => {
      if (typeof body === 'string' && body.includes('<script')) {
        return original(
          body.replace(/<script(?![^>]*src=)/gi, `<script nonce="${nonce}"`),
        );
      }
      return original(body);
    };
    next();
  });
  // The admin console's Academy and Bonus quiz forms send a whole lesson or
  // quiz (as JSON in one field): past the default 100 kB form limit once a
  // quiz is long or written in Hindi. Only those pages get a higher limit;
  // Nest's own parser, registered later, skips a body already read. (Named
  // so Nest doesn't take it for its global form parser and skip that.)
  const bigForms = urlencoded({ extended: true, limit: '1mb' });
  app.use(
    ['/admin/academy', '/admin/quizzes'],
    function academyFormParser(
      req: Request,
      res: Response,
      next: NextFunction,
    ) {
      bigForms(req, res, next);
    },
  );
  // gzip/deflate JSON responses. The mobile app pulls large payloads
  // (portfolios, option chains, leaderboards, scanners) over mobile networks;
  // compressing them cuts transfer size ~70-85% for a big latency win.
  app.use(compression());
  // credentials:false — the mobile app authenticates with Bearer tokens (not
  // cookies) and the admin dashboard is same-origin, so nothing legitimately
  // needs credentialed cross-origin requests. Reflecting any origin WITH
  // credentials would let a malicious site ride a victim's admin cookie; with
  // credentials off, a cross-origin caller can never read authenticated data.
  app.enableCors({ origin: true, credentials: false });
  // In production the app sits behind a TLS-terminating reverse proxy
  // (api.stockvirtue.com). Trust the first proxy hop so req.ip and the
  // X-Forwarded-* headers reflect the real client/host — used by audit-log
  // IPs and the admin CSRF same-site check.
  const httpAdapter = app.getHttpAdapter().getInstance() as {
    set: (key: string, value: unknown) => void;
  };
  httpAdapter.set('trust proxy', 1);
  // Admin dashboard lives at /admin/*; the mobile JSON API lives under
  // /api/*. Without the explicit exclude every admin URL would 404 at
  // the bare path and resolve only at /api/admin/*, which is ugly.
  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'admin', method: RequestMethod.ALL },
      { path: 'admin/{*path}', method: RequestMethod.ALL },
    ],
  });
  // URI versioning for the newsroom APIs (/api/v1/...). Every existing
  // controller is version-neutral by default, so all current /api/... routes
  // (and the app versions calling them) keep working unchanged.
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: VERSION_NEUTRAL,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  const port = config.get('port', { infer: true });
  const host = config.get('host', { infer: true });
  await app.listen(port, host);
  logger.log(`StockVirtue backend listening on http://${host}:${port}/api`);
  logger.log(`Admin dashboard:        http://${host}:${port}/admin/login`);
}
void bootstrap();
