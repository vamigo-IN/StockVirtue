import { randomBytes } from 'node:crypto';

/**
 * Public announcements on the app's Home screen (owner, 9 Dec 2026): short
 * notices the admin console publishes for everyone, shown as banners under
 * the market indices, with the current bonus quiz under them. All of it is
 * one site_config row, like the app's ad settings.
 *
 * The app hides an announcement a person dismissed on that phone. Editing
 * it keeps it hidden for them, unless the admin ticks "Show it again",
 * which raises its version: the app then shows the new version to everyone.
 */
export const APP_ANNOUNCEMENTS_KEY = 'app.announcements';

export const ANNOUNCEMENT_TONES = [
  { id: 'info', label: 'News (blue)' },
  { id: 'success', label: 'Good news (green)' },
  { id: 'warning', label: 'Heads-up (amber)' },
  { id: 'promo', label: 'Offer or contest (gold)' },
] as const;
export type AnnouncementTone = (typeof ANNOUNCEMENT_TONES)[number]['id'];

/** In-app screens a button can open (the app knows each by this id). */
export const APP_SCREENS = [
  { id: 'academy', label: 'Trading Academy (lessons and bonus quizzes)' },
  { id: 'ipo', label: 'IPOs' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'rooms', label: 'Rooms' },
  { id: 'news', label: 'All news' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'achievements', label: 'Achievements' },
  { id: 'search', label: 'Search stocks' },
] as const;
export type AppScreen = (typeof APP_SCREENS)[number]['id'];

export const ANNOUNCEMENT_LIMITS = {
  title: 80,
  body: 280,
  buttonLabel: 24,
  url: 500,
  /** Kept at once: live, scheduled, drafts and ended ones. */
  count: 50,
  /** Shown in the app at once, in the admin's order. */
  shown: 3,
} as const;

export type AnnouncementButton =
  { label: string; screen: AppScreen } | { label: string; url: string };

export interface Announcement {
  /** 12 hex characters. */
  id: string;
  /** Raised by "Show it again": people who dismissed it see it again. */
  version: number;
  title: string;
  /** May be empty: a one-line announcement. */
  body: string;
  tone: AnnouncementTone;
  button: AnnouncementButton | null;
  /** Off: the app shows no close button (keep for what everyone must see). */
  dismissible: boolean;
  published: boolean;
  /** ISO times; null: from now on / until unpublished. */
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AnnouncementsDoc {
  /** In the order the app shows them. */
  items: Announcement[];
  /** Show the current bonus quiz in the Home banner, under announcements. */
  showBonusQuiz: boolean;
}

export type AnnouncementStatus = 'draft' | 'scheduled' | 'live' | 'ended';

/** The admin's input for one announcement (what the form edits). */
export interface AnnouncementInput {
  title: string;
  body: string;
  tone: AnnouncementTone;
  button: AnnouncementButton | null;
  dismissible: boolean;
  published: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface AnnouncementProblem {
  field: string;
  message: string;
}

export function emptyDoc(): AnnouncementsDoc {
  return { items: [], showBonusQuiz: true };
}

export function blankInput(): AnnouncementInput {
  return {
    title: '',
    body: '',
    tone: 'info',
    button: null,
    dismissible: true,
    published: true,
    startsAt: null,
    endsAt: null,
  };
}

export function newAnnouncementId(): string {
  return randomBytes(6).toString('hex');
}

export const ANNOUNCEMENT_ID_RE = /^[0-9a-f]{12}$/;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** One line: newlines and runs of spaces become single spaces. */
function oneLine(v: unknown): string {
  return str(v).replace(/\s+/g, ' ').trim();
}

/** Paragraph text: trimmed, at most one blank line in a row. */
function paragraph(v: unknown): string {
  return str(v)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isTone(v: unknown): v is AnnouncementTone {
  return ANNOUNCEMENT_TONES.some((t) => t.id === v);
}

function isScreen(v: unknown): v is AppScreen {
  return APP_SCREENS.some((s) => s.id === v);
}

/** An https address, or null. */
export function httpsUrl(v: unknown): string | null {
  const raw = str(v).trim();
  if (!raw || raw.length > ANNOUNCEMENT_LIMITS.url) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || !u.hostname.includes('.')) return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseButton(v: unknown): AnnouncementButton | null {
  if (!v || typeof v !== 'object') return null;
  const b = v as Record<string, unknown>;
  const label = oneLine(b.label).slice(0, ANNOUNCEMENT_LIMITS.buttonLabel);
  if (!label) return null;
  if (isScreen(b.screen)) return { label, screen: b.screen };
  const url = httpsUrl(b.url);
  return url ? { label, url } : null;
}

/** The stored row, read defensively: anything odd is dropped or defaulted. */
export function parseDoc(raw: unknown): AnnouncementsDoc {
  const doc = emptyDoc();
  if (!raw || typeof raw !== 'object') return doc;
  const r = raw as Record<string, unknown>;
  if (typeof r.showBonusQuiz === 'boolean') {
    doc.showBonusQuiz = r.showBonusQuiz;
  }
  const items = Array.isArray(r.items) ? r.items : [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const id = str(a.id);
    const title = oneLine(a.title).slice(0, ANNOUNCEMENT_LIMITS.title);
    if (!ANNOUNCEMENT_ID_RE.test(id) || seen.has(id) || !title) continue;
    seen.add(id);
    const version =
      typeof a.version === 'number' && Number.isInteger(a.version)
        ? Math.max(1, a.version)
        : 1;
    const createdAt = isoOrNull(a.createdAt) ?? new Date(0).toISOString();
    doc.items.push({
      id,
      version,
      title,
      body: paragraph(a.body).slice(0, ANNOUNCEMENT_LIMITS.body),
      tone: isTone(a.tone) ? a.tone : 'info',
      button: parseButton(a.button),
      dismissible: a.dismissible !== false,
      published: a.published === true,
      startsAt: isoOrNull(a.startsAt),
      endsAt: isoOrNull(a.endsAt),
      createdAt,
      updatedAt: isoOrNull(a.updatedAt) ?? createdAt,
    });
    if (doc.items.length >= ANNOUNCEMENT_LIMITS.count) break;
  }
  return doc;
}

export function announcementStatus(
  a: Pick<Announcement, 'published' | 'startsAt' | 'endsAt'>,
  now: Date,
): AnnouncementStatus {
  if (!a.published) return 'draft';
  const t = now.getTime();
  if (a.endsAt && new Date(a.endsAt).getTime() <= t) return 'ended';
  if (a.startsAt && new Date(a.startsAt).getTime() > t) return 'scheduled';
  return 'live';
}

/** What GET /api/app/announcements sends: the live ones, in order. */
export function appView(doc: AnnouncementsDoc, now: Date) {
  return {
    serverNow: now.toISOString(),
    showBonusQuiz: doc.showBonusQuiz,
    announcements: doc.items
      .filter((a) => announcementStatus(a, now) === 'live')
      .slice(0, ANNOUNCEMENT_LIMITS.shown)
      .map((a) => ({
        id: a.id,
        version: a.version,
        title: a.title,
        body: a.body,
        tone: a.tone,
        dismissible: a.dismissible,
        button: a.button,
        endsAt: a.endsAt,
      })),
  };
}

/** The admin's input as stored (keeps id, version and createdAt). */
export function toAnnouncement(
  input: AnnouncementInput,
  base: Pick<Announcement, 'id' | 'version' | 'createdAt'>,
  now: Date,
): Announcement {
  return {
    id: base.id,
    version: base.version,
    title: input.title,
    body: input.body,
    tone: input.tone,
    button: input.button,
    dismissible: input.dismissible,
    published: input.published,
    startsAt: input.startsAt?.toISOString() ?? null,
    endsAt: input.endsAt?.toISOString() ?? null,
    createdAt: base.createdAt,
    updatedAt: now.toISOString(),
  };
}

export function inputOf(a: Announcement): AnnouncementInput {
  return {
    title: a.title,
    body: a.body,
    tone: a.tone,
    button: a.button,
    dismissible: a.dismissible,
    published: a.published,
    startsAt: a.startsAt ? new Date(a.startsAt) : null,
    endsAt: a.endsAt ? new Date(a.endsAt) : null,
  };
}

/** A checkbox: present ("on") when ticked. */
export function ticked(v: unknown): boolean {
  return v === 'on' || v === 'true' || v === '1' || v === true;
}

/**
 * The admin form, checked. [parseTime] reads a datetime-local value as
 * India time (academy-forms.ts parseIstLocal). Problems name the field.
 */
export function announcementFromForm(
  body: Record<string, unknown>,
  parseTime: (v: unknown) => Date | null,
): { input: AnnouncementInput; problems: AnnouncementProblem[] } {
  const problems: AnnouncementProblem[] = [];
  const L = ANNOUNCEMENT_LIMITS;

  const title = oneLine(body.title);
  if (!title) {
    problems.push({ field: 'title', message: 'Title: write one.' });
  } else if (title.length > L.title) {
    problems.push({
      field: 'title',
      message: `Title: at most ${L.title} characters (it has ${title.length}).`,
    });
  }

  const text = paragraph(body.body);
  if (text.length > L.body) {
    problems.push({
      field: 'body',
      message: `Message: at most ${L.body} characters (it has ${text.length}).`,
    });
  }

  const tone: AnnouncementTone = isTone(body.tone) ? body.tone : 'info';

  let button: AnnouncementButton | null = null;
  const label = oneLine(body.buttonLabel);
  const target = str(body.buttonTarget);
  if (label.length > L.buttonLabel) {
    problems.push({
      field: 'buttonLabel',
      message: `Button text: at most ${L.buttonLabel} characters.`,
    });
  }
  if (target === 'url') {
    const url = httpsUrl(body.buttonUrl);
    if (!url) {
      problems.push({
        field: 'buttonUrl',
        message:
          'Button link: a full web address starting with https:// (for example https://stockvirtue.com/news).',
      });
    } else if (!label) {
      problems.push({
        field: 'buttonLabel',
        message: 'Button text: write it (for example “Read more”).',
      });
    } else {
      button = { label, url };
    }
  } else if (isScreen(target)) {
    if (!label) {
      problems.push({
        field: 'buttonLabel',
        message: 'Button text: write it (for example “Open the Academy”).',
      });
    } else {
      button = { label, screen: target };
    }
  } else if (label) {
    problems.push({
      field: 'buttonTarget',
      message: 'Button: pick what it opens, or clear its text for no button.',
    });
  }

  const startsRaw = str(body.startsAt).trim();
  const endsRaw = str(body.endsAt).trim();
  const startsAt = startsRaw ? parseTime(startsRaw) : null;
  const endsAt = endsRaw ? parseTime(endsRaw) : null;
  if (startsRaw && !startsAt) {
    problems.push({
      field: 'startsAt',
      message: 'Shows from: a date and time, or leave it empty for “now”.',
    });
  }
  if (endsRaw && !endsAt) {
    problems.push({
      field: 'endsAt',
      message: 'Shows until: a date and time, or leave it empty.',
    });
  }
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    problems.push({
      field: 'endsAt',
      message: 'Shows until: must be after “Shows from”.',
    });
  }

  return {
    input: {
      title: title.slice(0, L.title),
      body: text.slice(0, L.body),
      tone,
      button,
      dismissible: ticked(body.dismissible),
      published: ticked(body.published),
      startsAt,
      endsAt,
    },
    problems,
  };
}
