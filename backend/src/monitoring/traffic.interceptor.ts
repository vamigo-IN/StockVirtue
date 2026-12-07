import { randomUUID } from 'node:crypto';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import type { NextFunction, Request, Response } from 'express';
import { statusForError } from '../common/all-exceptions.filter';
import { MonitoringService } from './monitoring.service';

/// Marks a request that got past the guards to the interceptor, which
/// records it; recordRejections records the ones that never did.
const REACHED_HANDLER = Symbol('traffic.reachedHandler');

/// Express request enriched by our guards: passport sets `user`, AdminGuard
/// sets `adminId`. (`req.route` is already on Express's Request, typed loosely.)
interface AuthedRequest extends Request {
  user?: { id?: string };
  adminId?: string;
  /** Set once the request passes every guard (see TrafficInterceptor). */
  [REACHED_HANDLER]?: true;
}

/// The label for a request no route matched (a 404 from Nest's router).
export const NO_ROUTE = '(no such route)';
/// The label for one answered before routing (e.g. a body too large).
export const BEFORE_ROUTING = '(rejected before routing)';

/// Collapses long/opaque path segments (ids, cuids, tokens, numbers) to ":id"
/// so unmatched routes still bucket cleanly instead of exploding the label set.
function normalizePath(path: string): string {
  return (
    path
      .split('/')
      .map((seg) => {
        if (!seg) return seg;
        if (/^\d+$/.test(seg)) return ':id';
        if (/^c[a-z0-9]{20,}$/.test(seg)) return ':id'; // cuid
        if (seg.length >= 24) return ':id'; // long token
        return seg;
      })
      .slice(0, 8)
      .join('/') || '/'
  );
}

/// Global interceptor that records every request into the monitoring
/// subsystem. All work is post-response and fire-and-forget — it never awaits
/// the record and never throws into the request path.
@Injectable()
export class TrafficInterceptor implements NestInterceptor {
  constructor(private readonly monitoring: MonitoringService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http' || !this.monitoring.isEnabled()) {
      return next.handle();
    }
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    req[REACHED_HANDLER] = true;
    const start = Date.now();

    // Correlation id: echo an inbound one or mint a fresh id.
    const requestId =
      (req.headers['x-request-id'] as string | undefined) || randomUUID();
    res.setHeader('x-request-id', requestId);

    const finish = (status: number) => {
      const routeTemplate = (req.route as { path?: string } | undefined)?.path;
      const base = req.baseUrl || '';
      const route = routeTemplate
        ? `${base}${routeTemplate}`
        : normalizePath(req.path || req.originalUrl || '/');
      const userId = req.user?.id ?? req.adminId ?? null;
      void this.monitoring.record({
        method: req.method,
        route,
        status,
        latencyMs: Date.now() - start,
        userId,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        requestId,
      });
    };

    return next.handle().pipe(
      tap({
        next: () => finish(res.statusCode),
        // On error the filter hasn't answered yet: record the status it
        // will answer with (a broker hold is the caller's 503, not a 500).
        error: (err: unknown) => finish(statusForError(err)),
      }),
    );
  }
}

/// Express middleware recording the requests turned down before they reach
/// TrafficInterceptor, which only sees what got past every guard: a missing
/// or expired token (401), a blocked IP (403), a throttle (429), a route that
/// doesn't exist (404), a body too large (413). Without it the Traffic page
/// never counted them. Only refusals (status ≥ 400) are recorded: a CORS
/// preflight or a guard's own redirect isn't one.
///
/// They're recorded as `preHandler`, so they don't feed the auth-failure and
/// throttle signals: most such 401s are apps with an expired token, and many
/// users behind one carrier IP would trip a per-IP signal (and, with
/// MONITORING_AUTO_BLOCK on, block every one of them). The request-flood
/// signal still counts them.
export function recordRejections(monitoring: MonitoringService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!monitoring.isEnabled()) return next();
    const start = Date.now();
    res.once('finish', () => {
      const authed = req as AuthedRequest;
      if (authed[REACHED_HANDLER] || res.statusCode < 400) return;
      const template = (req.route as { path?: string } | undefined)?.path;
      // Nest answers an unknown path under the prefix from a catch-all route
      // ("/api*path"): no route of ours matched.
      const unmatched =
        res.statusCode === 404 && (!template || template.includes('*'));
      void monitoring.record({
        method: req.method,
        route: unmatched
          ? NO_ROUTE
          : template
            ? `${req.baseUrl || ''}${template}`
            : BEFORE_ROUTING,
        status: res.statusCode,
        latencyMs: Date.now() - start,
        userId: authed.user?.id ?? authed.adminId ?? null,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        requestId: (req.headers['x-request-id'] as string | undefined) ?? null,
        preHandler: true,
      });
    });
    next();
  };
}
