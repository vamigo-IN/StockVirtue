import { slugify } from '../newsroom/slug';

/**
 * A hosted tournament's address on the website:
 * /organizers/<organizer>/<name>-<first 8 characters of its id>. Only the
 * last part finds it, so a renamed tournament's old links still work.
 */
export function tournamentKey(t: { id: string; name: string }): string {
  return `${slugify(t.name, 50) || 'tournament'}-${t.id.slice(0, 8)}`;
}

/** The start of the tournament's id in an address, or null. */
export function idStartOf(key: string): string | null {
  return /(?:^|-)([0-9a-f]{8})$/.exec(key)?.[1] ?? null;
}
