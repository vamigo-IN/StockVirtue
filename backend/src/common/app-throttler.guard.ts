import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Socket } from 'socket.io';

/**
 * The app-wide rate limit (ThrottlerModule's default and @Throttle on routes).
 *
 * ThrottlerGuard reads an Express request and response from every context, and
 * a global guard also runs on Socket.IO messages, where neither exists: the
 * "request" is the socket, which has no `ip`, so every socket of every user
 * counted as the same client (one limit shared by the whole app, after which
 * everyone's tick subscriptions were refused for a minute), and the
 * "response" is the message body, so a message without one crashed the guard.
 * A socket message counts here against its own account and sets no headers.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected getRequestResponse(context: ExecutionContext): {
    req: Record<string, unknown>;
    res: Record<string, unknown>;
  } {
    if (context.getType() !== 'ws') return super.getRequestResponse(context);
    const client = context.switchToWs().getClient<Socket>();
    return {
      req: { ip: socketTracker(client), headers: client.handshake.headers },
      res: {},
    };
  }
}

/**
 * Who a socket message counts against: the signed-in account, else the
 * client's address. Behind the reverse proxy the socket address is the
 * proxy's, so the address is the proxy's own (last) X-Forwarded-For entry, as
 * Express reads it for HTTP with `trust proxy 1`.
 */
export function socketTracker(client: Socket): string {
  const userId = (client.data as { userId?: unknown } | undefined)?.userId;
  if (typeof userId === 'string' && userId) return `user:${userId}`;
  const header = client.handshake.headers['x-forwarded-for'];
  const forwarded = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return forwarded.pop() ?? client.handshake.address;
}
