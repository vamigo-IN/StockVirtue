/** Elements with no closing tag. */
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;

/**
 * Splits a story's sanitised HTML right after its `n`th top-level
 * paragraph (a `</p>` that closes back to the top, never one inside a
 * quote, list, table or figure), for an ad place in the text. Null when
 * the run has no paragraph after that one (the ad would end the story) or
 * the markup can't be followed safely (unbalanced tags).
 */
export function splitAfterParagraph(html: string, n: number): [string, string] | null {
  if (n < 1 || !html) return null;
  let depth = 0;
  let seen = 0;
  let cut = -1;
  TAG.lastIndex = 0;
  for (let m = TAG.exec(html); m; m = TAG.exec(html)) {
    const [whole, closing, rawName, selfClosing] = m;
    const name = rawName.toLowerCase();
    if (closing) {
      depth--;
      if (depth < 0) return null;
      if (name === 'p' && depth === 0) {
        seen++;
        if (seen === n) cut = m.index + whole.length;
        else if (seen === n + 1 && cut >= 0) {
          return [html.slice(0, cut), html.slice(cut)];
        }
      }
    } else if (!selfClosing && !VOID.has(name)) {
      depth++;
    }
  }
  return null;
}
