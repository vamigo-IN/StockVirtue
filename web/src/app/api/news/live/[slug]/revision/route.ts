import { NextResponse } from 'next/server';
import { API_V1 } from '@/portal/backend';

/**
 * What an open live page asks every half minute: the blog's revision
 * (it goes up with every change readers can see) and whether it still runs.
 * Tiny, and shared by every reader of the blog for a few seconds.
 */
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ slug: string }> };

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Seconds an answer is reused when no refresh call comes. */
const TTL = 5;

export async function GET(_req: Request, ctx: Ctx) {
  const { slug } = await ctx.params;
  if (slug.length > 90 || !SLUG.test(slug)) {
    return NextResponse.json(
      { statusCode: 404, message: 'Not found.' },
      { status: 404, headers: { 'cache-control': 'no-store' } },
    );
  }
  try {
    const upstream = await fetch(`${API_V1}/news/live/${slug}/revision`, {
      headers: { accept: 'application/json' },
      next: { revalidate: TTL, tags: ['live'] },
      signal: AbortSignal.timeout(5_000),
    });
    return new NextResponse(await upstream.text(), {
      status: upstream.ok ? 200 : upstream.status === 404 ? 404 : 502,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch {
    return NextResponse.json(
      { statusCode: 502, message: 'Unavailable right now.' },
      { status: 502, headers: { 'cache-control': 'no-store' } },
    );
  }
}
