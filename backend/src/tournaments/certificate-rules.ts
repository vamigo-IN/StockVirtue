import { randomInt } from 'node:crypto';

/**
 * What a certificate says and how its code looks, without the database.
 * Shared by the app's API, the organizer portal and the website's check page.
 */

// ─── Codes ────────────────────────────────────────────────────────────

/** No 0/O or 1/I/L: a code is read off paper and typed in. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CERTIFICATE_CODE_LENGTH = 12;

export function newCertificateCode(): string {
  let out = '';
  for (let i = 0; i < CERTIFICATE_CODE_LENGTH; i++) {
    out += ALPHABET[randomInt(0, ALPHABET.length)];
  }
  return out;
}

/** "7k2m-9qxr 4twa" → "7K2M9QXR4TWA"; null when it can't be a code. */
export function parseCertificateCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 40) return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length === CERTIFICATE_CODE_LENGTH ? code : null;
}

/** "7K2M9QXR4TWA" → "7K2M-9QXR-4TWA", as printed and in the link. */
export function showCertificateCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

/** The check page, which the QR code opens. */
export function certificateUrl(siteUrl: string, code: string): string {
  return `${siteUrl}/certificate/${showCertificateCode(code)}`;
}

// ─── The result on it ─────────────────────────────────────────────────

/** The winners' design goes to the top three; everyone else took part. */
export type CertificateAward = 'first' | 'second' | 'third' | 'participant';

export function awardOf(rank: number | null): CertificateAward {
  if (rank === 1) return 'first';
  if (rank === 2) return 'second';
  if (rank === 3) return 'third';
  return 'participant';
}

// ─── Names ────────────────────────────────────────────────────────────

export const HOLDER_NAME_MAX = 60;
/** How often someone may correct the name on their certificate. */
export const HOLDER_NAME_CHANGES = 3;

const LETTER = /\p{L}/u;

/** Their name in the app as a certificate first shows it; null for none. */
export function holderNameFrom(displayName: string | null): string | null {
  const name = tidy(displayName ?? '')
    .slice(0, HOLDER_NAME_MAX)
    .trim();
  return LETTER.test(name) ? name : null;
}

/** A name someone typed for their certificate, or what's wrong with it. */
export function checkHolderName(
  raw: unknown,
): { name: string } | { problem: string } {
  const name = typeof raw === 'string' ? tidy(raw) : '';
  if (name.length < 2) return { problem: 'Enter your full name.' };
  if (name.length > HOLDER_NAME_MAX) {
    return { problem: `Keep the name under ${HOLDER_NAME_MAX} characters.` };
  }
  // Letters of any script (with the joiners some need), spaces, and what
  // names are written with.
  if (!/^[\p{L}\p{M}](?:[\p{L}\p{M}\u200c .'’-]|\u200d)*$/u.test(name)) {
    return {
      problem: 'Use letters and spaces only, as on your college or work ID.',
    };
  }
  return { name };
}

/**
 * A participant as the website's standings name them: the first name and the
 * last name's initial ("Aarav S."). A single name stays as it is. Anything
 * that could be an email address or a phone number is never shown.
 */
export function publicName(displayName: string | null): string {
  const name = tidy(displayName ?? '');
  if (!LETTER.test(name) || name.includes('@') || /\d{6}/.test(name)) {
    return 'Trader';
  }
  const words = name.split(' ').filter((w) => LETTER.test(w));
  const first = graphemes(words[0]).slice(0, 20).join('');
  if (words.length < 2) return first;
  const initial = graphemes(words[words.length - 1]).find((g) =>
    LETTER.test(g),
  );
  return initial ? `${first} ${initial.toUpperCase()}.` : first;
}

/** One line: no control or invisible characters, single spaces. */
function tidy(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(
      /[\p{Cc}\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Whole letters, so a Hindi name isn't cut inside one (कु stays कु). */
function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}
