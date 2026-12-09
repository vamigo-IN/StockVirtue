import { NextResponse, type NextRequest } from 'next/server';

/**
 * Staff portal and organizer dashboard pages only: tells server components
 * which page was asked for, so a signed-out visitor can be sent back to it
 * after signing in. Not the portals' APIs (/admin/api, /organizer/api): for
 * any route it runs on, Next copies the request body for the proxy and keeps
 * only the first 10 MB, which would cut large image uploads short. (Next 16
 * renamed middleware to proxy.)
 */
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set('x-portal-path', req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ['/admin', '/admin/((?!api/).*)', '/organizer/admin', '/organizer/admin/:path*'],
};
