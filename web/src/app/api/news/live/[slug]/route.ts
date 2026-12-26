import { NextResponse, type NextRequest } from 'next/server';
import { API_V1 } from '@/portal/backend';

/**
 * A live blog's newest page of updates (or, with `before`, an older page),
 * for the open live page in the browser. It asks only when the revision
 * changed (see ./revision), and every reader of a blog shares one fetch for
 * a few seconds (Next's data cache, dropped at once by the API's `live`
 * refresh call), so the API sees a handful of requests however many people
 * follow the blog.
 */
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ slug: string }> };

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Seconds a page is reused when no refresh call comes. */
const TTL = 5;

const fail = (status: number) =>
  NextResponse.json(
    {
      statusCode: status,
      message:
        status === 404
          ? 'Not found.'
          : 'The live blog is unavailable right now.',
    },
    { status, headers: { 'cache-control': 'no-store' } },
  );

export async function GET(req: NextRequest, ctx: Ctx) {
  const { slug } = await ctx.params;
  const before = req.nextUrl.searchParams.get('before');
  if (slug.length > 90 || !SLUG.test(slug)) return fail(404);
  if (before !== null && !UUID.test(before)) return fail(400);
  const q = new URLSearchParams({ format: 'web' });
  if (before) q.set('before', before);
  let upstream: Response;
  try {
    upstream = await fetch(`${API_V1}/news/live/${slug}?${q}`, {
      headers: { accept: 'application/json' },
      next: { revalidate: TTL, tags: ['live'] },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    return fail(502);
  }
  if (upstream.status === 404) return fail(404);
  if (!upstream.ok) return fail(502);
  return new NextResponse(await upstream.text(), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}
