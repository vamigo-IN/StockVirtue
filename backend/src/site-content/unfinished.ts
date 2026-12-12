/**
 * "[To fill in: …]" notes: the seeded publisher drafts (seed/publisher-pages.ts)
 * leave one wherever only the owner knows the fact (a name, the funding). A
 * draft may keep them; a publish may not.
 */
export const TO_FILL_IN = '[To fill in';

export const UNFINISHED_MESSAGE =
  'This page still has a "[To fill in …]" note. Replace it with the real details, then publish.';

/**
 * The path of the first field that still holds a note ("intro",
 * "seo.description"; a document is named as a whole: "body"), or null.
 */
export function unfinishedPath(value: unknown, path = ''): string | null {
  if (typeof value === 'string')
    return value.includes(TO_FILL_IN) ? path : null;
  if (!value || typeof value !== 'object') return null;
  if ((value as { type?: unknown }).type === 'doc') {
    return JSON.stringify(value).includes(TO_FILL_IN) ? path : null;
  }
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const found = unfinishedPath(v, `${path}[${i}]`);
      if (found !== null) return found;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value)) {
    const found = unfinishedPath(v, path ? `${path}.${k}` : k);
    if (found !== null) return found;
  }
  return null;
}
