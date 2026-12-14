/**
 * Trading Academy content as the admin console writes it and the app reads
 * it (owner, 8 Dec 2026: lessons, their quick quizzes and bonus quizzes are
 * made and changed in the admin console). Pure: the shapes, their limits,
 * and the checks every save goes through.
 */
import { type ChartSpec, parseChart, storedChart } from './academy-chart';

/**
 * Icon names a lesson or example card can use. The app maps each name to
 * an icon (mobile/lib/features/academy/academy_icons.dart): keep both lists
 * in step. An app that doesn't know a name shows a graduation cap.
 */
export const ACADEMY_ICONS = [
  'account_balance',
  'account_balance_outlined',
  'account_tree_outlined',
  'auto_graph',
  'bar_chart',
  'bolt',
  'calculate_outlined',
  'call_split',
  'candlestick_chart',
  'compare_arrows',
  'currency_rupee',
  'directions_car_outlined',
  'emoji_events_outlined',
  'event_repeat',
  'gavel',
  'horizontal_split',
  'insights',
  'lightbulb_outline',
  'local_fire_department_outlined',
  'memory',
  'menu_book_outlined',
  'newspaper',
  'percent',
  'pie_chart_outline',
  'psychology_outlined',
  'quiz_outlined',
  'receipt_long_outlined',
  'savings_outlined',
  'school',
  'shield_outlined',
  'shopping_basket_outlined',
  'show_chart',
  'speed',
  'stacked_line_chart',
  'straighten',
  'swap_vert',
  'timeline',
  'timer_outlined',
  'trending_down',
  'trending_up',
  'tune',
  'verified_outlined',
  'warning_amber_rounded',
  'workspace_premium_outlined',
] as const;

/** The tints the admin console offers first (any #RRGGBB is accepted). */
export const ACADEMY_TINTS = [
  '#22C55E',
  '#06B6D4',
  '#6366F1',
  '#8B5CF6',
  '#EC4899',
  '#F59E0B',
] as const;

export const CONTENT_LIMITS = {
  slug: 40,
  title: 80,
  blurb: 240,
  heading: 120,
  body: 1500,
  cards: { min: 1, max: 20 },
  question: 300,
  option: 160,
  options: { min: 2, max: 6 },
  why: 500,
  /** A lesson's quick quiz: none (the lesson completes when read) to 10. */
  lessonQuestions: { min: 0, max: 10 },
  /** A bonus quiz. */
  bonusQuestions: { min: 1, max: 30 },
} as const;

export type CardKind = 'note' | 'example' | 'chart';

/**
 * One reading card. Example cards carry an icon and a tint; chart cards a
 * chart (academy-chart.ts), drawn above their text. Apps from before
 * charts (1.5.5 and older) show a chart card as a note: its text must make
 * sense on its own.
 */
export interface LessonCard {
  kind: CardKind;
  heading: string;
  body: string;
  icon?: string;
  tint?: string;
  chart?: ChartSpec;
  /**
   * A chart card whose chart couldn't be read, as typed: only while its
   * form comes back with problems, never saved.
   */
  chartDraft?: string;
}

/** One multiple-choice question; [answer] indexes [options]. */
export interface QuizQuestion {
  question: string;
  options: string[];
  answer: number;
  /** Why the answer is right: shown once the quiz is passed (or over). */
  why: string;
}

/** A problem with something typed in the admin console. */
export interface ContentProblem {
  field: string;
  message: string;
}

const SLUG = /^[a-z][a-z0-9_]{1,39}$/;
const TINT = /^#[0-9A-Fa-f]{6}$/;

/** Why [id] can't be a module or lesson id, or null when it can. */
export function slugProblem(id: string): string | null {
  if (SLUG.test(id)) return null;
  return 'Use 2–40 lowercase letters, digits or underscores, starting with a letter (e.g. "candles" or "options_basics").';
}

export function isIcon(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    (ACADEMY_ICONS as readonly string[]).includes(name)
  );
}

export function isTint(value: unknown): value is string {
  return typeof value === 'string' && TINT.test(value);
}

/** Trims [value] when it's a string; anything else is ''. */
export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** A required piece of text, at most [max] characters. */
export function textProblem(
  field: string,
  label: string,
  value: string,
  max: number,
  problems: ContentProblem[],
): void {
  if (!value) problems.push({ field, message: `${label} is required.` });
  else if (value.length > max) {
    problems.push({
      field,
      message: `${label} is ${value.length} characters; the most is ${max}.`,
    });
  }
}

/**
 * The cards a lesson form sent (a JSON array), checked. Bad cards are
 * reported, not dropped, so nothing typed is silently lost.
 */
export function parseCards(raw: unknown): {
  cards: LessonCard[];
  problems: ContentProblem[];
} {
  const problems: ContentProblem[] = [];
  const list = jsonList(raw, 'cards', 'the cards', problems);
  const cards: LessonCard[] = [];
  list.forEach((item, i) => {
    const c = isRecord(item) ? item : {};
    const at = `Card ${i + 1}`;
    const kind: CardKind =
      c.kind === 'example' ? 'example' : c.kind === 'chart' ? 'chart' : 'note';
    const heading = text(c.heading);
    const body = text(c.body);
    textProblem(
      `cards.${i}.heading`,
      `${at}’s heading`,
      heading,
      CONTENT_LIMITS.heading,
      problems,
    );
    textProblem(
      `cards.${i}.body`,
      `${at}’s text`,
      body,
      CONTENT_LIMITS.body,
      problems,
    );
    const card: LessonCard = { kind, heading, body };
    if (kind === 'example') {
      const icon = text(c.icon);
      const tint = text(c.tint).toUpperCase();
      if (!isIcon(icon)) {
        problems.push({
          field: `cards.${i}.icon`,
          message: `${at}: pick an icon.`,
        });
      }
      if (!isTint(tint)) {
        problems.push({
          field: `cards.${i}.tint`,
          message: `${at}: the colour must look like #22C55E.`,
        });
      }
      card.icon = icon;
      card.tint = tint;
    }
    if (kind === 'chart') {
      const chart = parseChart(c.chart, `cards.${i}.chart`, at);
      problems.push(...chart.problems);
      if (chart.spec) card.chart = chart.spec;
      else {
        card.chartDraft =
          typeof c.chart === 'string' ? c.chart : JSON.stringify(c.chart ?? '');
      }
    }
    cards.push(card);
  });
  const { min, max } = CONTENT_LIMITS.cards;
  if (cards.length < min || cards.length > max) {
    problems.push({
      field: 'cards',
      message: `A lesson has ${min}–${max} cards; this one has ${cards.length}.`,
    });
  }
  return { cards, problems };
}

/** The questions a quiz form sent (a JSON array), checked. */
export function parseQuestions(
  raw: unknown,
  limits: { min: number; max: number },
): { questions: QuizQuestion[]; problems: ContentProblem[] } {
  const problems: ContentProblem[] = [];
  const list = jsonList(raw, 'questions', 'the questions', problems);
  const questions: QuizQuestion[] = [];
  list.forEach((item, i) => {
    const q = isRecord(item) ? item : {};
    const at = `Question ${i + 1}`;
    const question = text(q.question);
    const why = text(q.why);
    const options = (Array.isArray(q.options) ? q.options : []).map(text);
    const answer = typeof q.answer === 'number' ? q.answer : Number(q.answer);
    textProblem(
      `questions.${i}.question`,
      at,
      question,
      CONTENT_LIMITS.question,
      problems,
    );
    textProblem(
      `questions.${i}.why`,
      `${at}’s explanation`,
      why,
      CONTENT_LIMITS.why,
      problems,
    );
    const { min, max } = CONTENT_LIMITS.options;
    if (options.length < min || options.length > max) {
      problems.push({
        field: `questions.${i}.options`,
        message: `${at} needs ${min}–${max} options; it has ${options.length}.`,
      });
    }
    options.forEach((o, j) =>
      textProblem(
        `questions.${i}.options.${j}`,
        `${at}, option ${j + 1}`,
        o,
        CONTENT_LIMITS.option,
        problems,
      ),
    );
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
      problems.push({
        field: `questions.${i}.options`,
        message: `${at} has the same option twice.`,
      });
    }
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) {
      problems.push({
        field: `questions.${i}.answer`,
        message: `${at}: mark the right option.`,
      });
    }
    questions.push({
      question,
      options,
      answer: Number.isInteger(answer) ? answer : 0,
      why,
    });
  });
  if (questions.length < limits.min || questions.length > limits.max) {
    problems.push({
      field: 'questions',
      message:
        limits.min === 0
          ? `A quiz has at most ${limits.max} questions; this one has ${questions.length}.`
          : `A quiz has ${limits.min}–${limits.max} questions; this one has ${questions.length}.`,
    });
  }
  return { questions, problems };
}

/** Questions as the app sees them: no answers, no explanations. */
export function withoutAnswers(
  questions: readonly QuizQuestion[],
): { question: string; options: string[] }[] {
  return questions.map((q) => ({ question: q.question, options: q.options }));
}

/**
 * Questions read back from the database. Saves are checked, so this only
 * guards against a hand-edited row: anything malformed is left out.
 */
export function storedQuestions(raw: unknown): QuizQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((q): QuizQuestion[] => {
    if (!isRecord(q) || typeof q.question !== 'string') return [];
    const options = Array.isArray(q.options)
      ? q.options.filter((o): o is string => typeof o === 'string')
      : [];
    const answer = typeof q.answer === 'number' ? q.answer : -1;
    if (options.length < 2 || answer < 0 || answer >= options.length) {
      return [];
    }
    return [
      {
        question: q.question,
        options,
        answer,
        why: typeof q.why === 'string' ? q.why : '',
      },
    ];
  });
}

/**
 * Cards read back from the database (see storedQuestions). A chart card
 * whose chart can't be read shows as a note.
 */
export function storedCards(raw: unknown): LessonCard[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c): LessonCard[] => {
    if (!isRecord(c) || typeof c.body !== 'string') return [];
    const card: LessonCard = {
      kind: c.kind === 'example' ? 'example' : 'note',
      heading: typeof c.heading === 'string' ? c.heading : '',
      body: c.body,
    };
    if (card.kind === 'example') {
      card.icon = typeof c.icon === 'string' ? c.icon : 'insights';
      card.tint = isTint(c.tint) ? c.tint : '#22C55E';
    }
    if (c.kind === 'chart') {
      const chart = storedChart(c.chart);
      if (chart) {
        card.kind = 'chart';
        card.chart = chart;
      }
    }
    return [card];
  });
}

/** Cards as they're saved: what the form needed only to come back goes. */
export function cardsToStore(cards: readonly LessonCard[]): LessonCard[] {
  return cards.map(({ chartDraft: _draft, ...card }) => card);
}

/** Words a reader reads in these cards (headings and text). */
export function cardWords(cards: readonly LessonCard[]): number {
  let words = 0;
  for (const c of cards) {
    words += `${c.heading} ${c.body}`.split(/\s+/).filter(Boolean).length;
  }
  return words;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A JSON array sent as a string (the editor's hidden field) or as is. */
function jsonList(
  raw: unknown,
  field: string,
  label: string,
  problems: ContentProblem[],
): unknown[] {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = raw.trim() ? JSON.parse(raw) : [];
    } catch {
      problems.push({
        field,
        message: `Couldn’t read ${label}. Reload the page and try again.`,
      });
      return [];
    }
  }
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    problems.push({
      field,
      message: `Couldn’t read ${label}. Reload the page and try again.`,
    });
    return [];
  }
  return value;
}
