/**
 * Draws a lesson chart (ChartScene, academy-chart.ts) as SVG, for the
 * website's lesson pages and the admin console's preview. The app draws the
 * same scene with its own painter.
 *
 * Two sizes: `wide` (720 units across, for computers and tablets) and
 * `narrow` (380 across, for phones, where a wide chart's words would
 * shrink too small to read). Colours aren't in the markup: every shape
 * carries a shape class and a tone class (`ln t-blue`), and the page's
 * stylesheet sets the tones (CHART_CSS below, the website's own copy in
 * web/src/styles/academy.css), so one chart suits a light or a dark page.
 *
 * Only our own numbers and escaped labels go in: no markup from the admin
 * console reaches the page through here.
 */
import type {
  ChartScene,
  ChartTick,
  ChartTone,
  ScenePanel,
  SceneLayer,
} from './academy-chart';

export type ChartSize = 'wide' | 'narrow';

interface Metrics {
  w: number;
  main: number;
  panel: number;
  font: number;
  gap: number;
  /** Room for the y axis's numbers, on the right. */
  axis: number;
  /** Room on the left. */
  left: number;
  row: number;
}

const SIZES: Record<ChartSize, Metrics> = {
  wide: { w: 720, main: 300, panel: 96, font: 13, gap: 14, axis: 68, left: 8, row: 22 },
  narrow: { w: 380, main: 220, panel: 80, font: 12, gap: 12, axis: 54, left: 4, row: 20 },
};

/** Escapes text for SVG. */
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** One decimal: plenty for a drawing, and short. */
const n = (v: number) => (Math.round(v * 10) / 10).toString();

/** About how wide `text` is at `font` (Hanken-like sans). */
const textWidth = (text: string, font: number) => text.length * font * 0.56;

const toneClass = (t: ChartTone) => `t-${t}`;

/** The chart as an SVG element (a string), sized `size`. */
export function chartSvg(scene: ChartScene, size: ChartSize = 'wide'): string {
  const m = SIZES[size];
  const out: string[] = [];
  const left = m.left;
  const right = m.w - m.axis;
  const plotW = right - left;
  // Room above the top: the highest number on the y axis is centred on its line.
  let y = Math.ceil(m.font * 0.75);

  // x scale: slot charts by number, x–y charts by value (with a margin).
  const slot = scene.slots;
  const span = scene.x.max - scene.x.min || 1;
  const xPad = slot === null ? span * 0.04 : 0;
  const x = (v: number) =>
    left + ((v - scene.x.min + xPad) / (span + 2 * xPad)) * plotW;
  const slotW = slot ? plotW / slot : 0;

  const yTitle = scene.yTitle;
  const panelsOut: string[] = [];
  scene.panels.forEach((panel, index) => {
    const first = index === 0;
    // The main panel's legend (and the y title) sits above it.
    if (first) {
      const items = legendItems(panel, yTitle);
      if (items.length) {
        const rows = layoutLegend(items, plotW, m.font);
        rows.forEach((row) => {
          y += m.row;
          let cx = left;
          for (const item of row) {
            panelsOut.push(legendItem(item, cx, y - 6, m.font));
            cx += item.width + 16;
          }
        });
        y += 6;
      }
    } else {
      y += m.gap;
    }
    const height = first ? m.main : Math.round(m.panel * panel.weight);
    const top = y;
    const bottom = y + height;
    panelsOut.push(drawPanel(panel, { top, bottom, left, right, x, slotW, m, first }));
    y = bottom;
  });

  // The x axis: words under it, and its title.
  const ticks = fitTicks(scene.x.ticks, x, m.font);
  if (ticks.length) {
    y += m.font + 8;
    for (const t of ticks) {
      const tx = x(t.at);
      const anchor = tx - textWidth(t.label, m.font) / 2 < 0 ? 'start' : tx + textWidth(t.label, m.font) / 2 > m.w ? 'end' : 'middle';
      out.push(`<text class="tk" x="${n(tx)}" y="${n(y)}" text-anchor="${anchor}">${esc(t.label)}</text>`);
    }
  }
  if (scene.x.title) {
    y += m.font + 8;
    out.push(`<text class="xt" x="${n(left + plotW / 2)}" y="${n(y)}" text-anchor="middle">${esc(scene.x.title)} →</text>`);
  }
  y += 6;

  return `<svg xmlns="http://www.w3.org/2000/svg" class="svc svc-${size}" viewBox="0 0 ${m.w} ${Math.ceil(y)}" font-size="${m.font}" role="img" aria-label="${esc(scene.alt)}"><title>${esc(scene.alt)}</title>${panelsOut.join('')}${out.join('')}</svg>`;
}

interface LegendCell {
  label: string;
  tone?: ChartTone;
  dash?: boolean;
  /** The y title: words only, no swatch. */
  plain?: boolean;
  width: number;
}

function legendItems(panel: ScenePanel, yTitle?: string): Omit<LegendCell, 'width'>[] {
  const items: Omit<LegendCell, 'width'>[] = [];
  if (yTitle) items.push({ label: yTitle, plain: true });
  for (const l of panel.legend) items.push({ label: l.label, tone: l.tone, dash: l.dash });
  return items;
}

function layoutLegend(
  items: Omit<LegendCell, 'width'>[],
  width: number,
  font: number,
): LegendCell[][] {
  const rows: LegendCell[][] = [[]];
  let used = 0;
  for (const it of items) {
    const w = textWidth(it.label, font) + (it.plain ? 0 : 22);
    if (used && used + w > width) {
      rows.push([]);
      used = 0;
    }
    rows[rows.length - 1].push({ ...it, width: w });
    used += w + 16;
  }
  return rows;
}

function legendItem(item: LegendCell, x0: number, yMid: number, font: number): string {
  if (item.plain) {
    return `<text class="yt" x="${n(x0)}" y="${n(yMid + font * 0.35)}">${esc(item.label)}</text>`;
  }
  const t = toneClass(item.tone ?? 'muted');
  return `<line class="lg ${t}${item.dash ? ' ds' : ''}" x1="${n(x0)}" y1="${n(yMid)}" x2="${n(x0 + 16)}" y2="${n(yMid)}"/><text class="lt" x="${n(x0 + 22)}" y="${n(yMid + font * 0.35)}">${esc(item.label)}</text>`;
}

/** Leaves out x labels that would overlap the one before. */
function fitTicks(ticks: ChartTick[], x: (v: number) => number, font: number): ChartTick[] {
  const out: ChartTick[] = [];
  let lastEnd = -Infinity;
  for (const t of ticks) {
    const w = textWidth(t.label, font);
    const start = x(t.at) - w / 2;
    if (start < lastEnd + 6) continue;
    out.push(t);
    lastEnd = start + w;
  }
  return out;
}

interface Frame {
  top: number;
  bottom: number;
  left: number;
  right: number;
  x: (v: number) => number;
  slotW: number;
  m: Metrics;
  first: boolean;
}

function drawPanel(panel: ScenePanel, f: Frame): string {
  const { top, bottom, left, right, m } = f;
  const { min, max } = panel.y;
  const y = (v: number) => bottom - ((v - min) / (max - min || 1)) * (bottom - top);
  const out: string[] = [];

  // Grid and the y axis's numbers.
  for (const t of panel.y.ticks) {
    const ty = y(t.at);
    if (ty < top - 0.5 || ty > bottom + 0.5) continue;
    out.push(`<line class="gr" x1="${n(left)}" y1="${n(ty)}" x2="${n(right)}" y2="${n(ty)}"/>`);
    out.push(`<text class="tk" x="${n(right + 6)}" y="${n(ty + m.font * 0.35)}">${esc(t.label)}</text>`);
  }
  out.push(`<line class="ax" x1="${n(left)}" y1="${n(bottom)}" x2="${n(right)}" y2="${n(bottom)}"/>`);
  // Words go on top of every shape, in the order they were placed.
  const labels: string[] = [];

  for (const layer of panel.layers) {
    out.push(drawLayer(layer, f, y, labels));
  }

  // A panel's name and legend, top left (indicator panels).
  if (!f.first && (panel.title || panel.legend.length)) {
    let cx = left + 4;
    const ty = top + m.font + 2;
    if (panel.title) {
      labels.push(`<text class="pt" x="${n(cx)}" y="${n(ty)}">${esc(panel.title)}</text>`);
      cx += textWidth(panel.title, m.font) + 14;
    }
    for (const l of panel.legend) {
      labels.push(`<line class="lg ${toneClass(l.tone)}" x1="${n(cx)}" y1="${n(ty - m.font * 0.35)}" x2="${n(cx + 14)}" y2="${n(ty - m.font * 0.35)}"/><text class="lt" x="${n(cx + 18)}" y="${n(ty)}">${esc(l.label)}</text>`);
      cx += textWidth(l.label, m.font) + 32;
    }
  }
  // No clip path: the axes already hold every value (academy-chart.ts), and
  // ids would clash between the charts on one page.
  return `<g>${out.join('')}${labels.join('')}</g>`;
}

function path(points: [number, number][]): string {
  return points.map(([px, py], i) => `${i ? 'L' : 'M'}${n(px)} ${n(py)}`).join('');
}

/** Runs of points without gaps (an indicator's warm-up is a gap). */
function runs(xs: number[], ys: (number | null)[]): [number, number][][] {
  const out: [number, number][][] = [];
  let cur: [number, number][] = [];
  ys.forEach((v, i) => {
    if (v === null) {
      if (cur.length) out.push(cur);
      cur = [];
    } else cur.push([xs[i], v]);
  });
  if (cur.length) out.push(cur);
  return out;
}

function drawLayer(
  layer: SceneLayer,
  f: Frame,
  y: (v: number) => number,
  labels: string[],
): string {
  const { left, right, top, bottom, x, slotW, m } = f;
  const font = m.font;
  switch (layer.t) {
    case 'zone': {
      const y1 = y(layer.y2);
      const y2 = y(layer.y1);
      if (layer.label) {
        labels.push(`<text class="lb ${toneClass(layer.tone)}" x="${n(left + 6)}" y="${n(Math.max(top + font, y1 + font + 2))}">${esc(layer.label)}</text>`);
      }
      return `<rect class="zn ${toneClass(layer.tone)}" x="${n(left)}" y="${n(y1)}" width="${n(right - left)}" height="${n(Math.max(1, y2 - y1))}"/>`;
    }
    case 'vspan': {
      const x1 = Math.max(left, x(layer.x1));
      const x2 = Math.min(right, x(layer.x2));
      if (layer.label) {
        labels.push(`<text class="lb ${toneClass(layer.tone)}" x="${n((x1 + x2) / 2)}" y="${n(top + font + 2)}" text-anchor="middle">${esc(layer.label)}</text>`);
      }
      return `<rect class="vs ${toneClass(layer.tone)}" x="${n(x1)}" y="${n(top)}" width="${n(Math.max(1, x2 - x1))}" height="${n(bottom - top)}"/>`;
    }
    case 'band': {
      const xs = layer.hi.map((_, i) => x(i));
      const parts: string[] = [];
      // Each run of known values is one closed shape.
      let start = -1;
      for (let i = 0; i <= layer.hi.length; i++) {
        const ok = i < layer.hi.length && layer.hi[i] !== null && layer.lo[i] !== null;
        if (ok && start < 0) start = i;
        if (!ok && start >= 0) {
          const upper: [number, number][] = [];
          const lower: [number, number][] = [];
          for (let j = start; j < i; j++) {
            upper.push([xs[j], y(layer.hi[j]!)]);
            lower.unshift([xs[j], y(layer.lo[j]!)]);
          }
          parts.push(`${path([...upper, ...lower])}Z`);
          start = -1;
        }
      }
      return parts.length ? `<path class="bn ${toneClass(layer.tone)}" d="${parts.join('')}"/>` : '';
    }
    case 'bars': {
      const out: string[] = [];
      const w = Math.max(1, slotW * (layer.labels ? 0.56 : 0.66));
      const base = y(layer.base);
      layer.ys.forEach((v, i) => {
        if (v === null) return;
        const cx = x(i);
        const vy = y(v);
        const yTop = Math.min(vy, base);
        const h = Math.max(1, Math.abs(base - vy));
        out.push(`<rect class="br ${toneClass(layer.tones[i] ?? 'accent')}" x="${n(cx - w / 2)}" y="${n(yTop)}" width="${n(w)}" height="${n(h)}" rx="${layer.labels ? 3 : 0}"/>`);
        const text = layer.labels?.[i];
        if (text) {
          const ly = v >= layer.base ? vy - 6 : vy + font + 4;
          labels.push(`<text class="bl" x="${n(cx)}" y="${n(ly)}" text-anchor="middle">${esc(text)}</text>`);
        }
      });
      return out.join('');
    }
    case 'candles': {
      const out: string[] = [];
      const bw = Math.max(1, Math.min(18, slotW * 0.62));
      layer.o.forEach((o, i) => {
        const c = layer.c[i];
        const t = toneClass(c >= o ? 'up' : 'down');
        const cx = x(i);
        out.push(`<line class="wk ${t}" x1="${n(cx)}" y1="${n(y(layer.h[i]))}" x2="${n(cx)}" y2="${n(y(layer.l[i]))}"/>`);
        const yTop = y(Math.max(o, c));
        const h = Math.max(1, y(Math.min(o, c)) - yTop);
        out.push(`<rect class="bd ${t}" x="${n(cx - bw / 2)}" y="${n(yTop)}" width="${n(bw)}" height="${n(h)}"/>`);
      });
      return out.join('');
    }
    case 'line': {
      const xs = layer.xs ? layer.xs.map(x) : layer.ys.map((_, i) => x(i));
      const parts = runs(xs, layer.ys.map((v) => (v === null ? null : y(v))));
      const cls = `ln ${toneClass(layer.tone)}${layer.thin ? ' th' : ''}${layer.dash ? ' ds' : ''}`;
      const out: string[] = [];
      if (layer.area) {
        // Shaded down to the panel's floor.
        const base = bottom;
        for (const run of parts) {
          const first = run[0];
          const last = run[run.length - 1];
          out.push(`<path class="ar ${toneClass(layer.tone)}" d="${path(run)}L${n(last[0])} ${n(base)}L${n(first[0])} ${n(base)}Z"/>`);
        }
      }
      for (const run of parts) out.push(`<path class="${cls}" d="${path(run)}"/>`);
      return out.join('');
    }
    case 'hline': {
      const ly = y(layer.y);
      if (ly < top - 0.5 || ly > bottom + 0.5) return '';
      if (layer.label) {
        const below = ly - font - 4 < top;
        const start = layer.labelAt === 'start';
        labels.push(`<text class="lb ${toneClass(layer.tone)}" x="${n(start ? left + 4 : right - 4)}" y="${n(below ? ly + font + 2 : ly - 5)}" text-anchor="${start ? 'start' : 'end'}">${esc(layer.label)}</text>`);
      }
      return `<line class="hl ${toneClass(layer.tone)}${layer.dash ? ' ds' : ''}" x1="${n(left)}" y1="${n(ly)}" x2="${n(right)}" y2="${n(ly)}"/>`;
    }
    case 'seg': {
      const x1 = x(layer.x1);
      const y1 = y(layer.y1);
      const x2 = x(layer.x2);
      const y2 = y(layer.y2);
      if (layer.label) {
        const w = textWidth(layer.label, font);
        const toRight = x2 + 6 + w <= right;
        const lx = toRight ? x2 + 6 : Math.max(left + 2, x2 - 6);
        const ly = y2 < top + font + 4 ? y2 + font + 4 : y2 - 6;
        labels.push(`<text class="lb ${toneClass(layer.tone)}" x="${n(lx)}" y="${n(ly)}" text-anchor="${toRight ? 'start' : 'end'}">${esc(layer.label)}</text>`);
      }
      return `<line class="sg ${toneClass(layer.tone)}${layer.dash ? ' ds' : ''}" x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}"/>`;
    }
    case 'mark': {
      const mx = x(layer.x);
      const my = y(layer.y);
      const s = 6;
      const above = layer.place === 'above';
      // A small triangle pointing at the candle, the words beyond it.
      const tip = above ? my - 5 : my + 5;
      const tri = above
        ? `M${n(mx)} ${n(tip)}L${n(mx - s)} ${n(tip - s * 1.4)}L${n(mx + s)} ${n(tip - s * 1.4)}Z`
        : `M${n(mx)} ${n(tip)}L${n(mx - s)} ${n(tip + s * 1.4)}L${n(mx + s)} ${n(tip + s * 1.4)}Z`;
      const w = textWidth(layer.label, font);
      const anchor = mx - w / 2 < left ? 'start' : mx + w / 2 > right ? 'end' : 'middle';
      const lx = anchor === 'start' ? Math.max(left + 2, mx - s) : anchor === 'end' ? Math.min(right - 2, mx + s) : mx;
      const ly = above ? tip - s * 1.4 - 5 : tip + s * 1.4 + font + 1;
      labels.push(`<path class="mk ${toneClass(layer.tone)}" d="${tri}"/><text class="ml ${toneClass(layer.tone)}" x="${n(lx)}" y="${n(ly)}" text-anchor="${anchor}">${esc(layer.label)}</text>`);
      return '';
    }
  }
}

/**
 * Colours for the admin console's dark pages. The website has its own copy
 * for its light pages (web/src/styles/academy.css); keep the shape rules
 * the same in both.
 */
export const CHART_CSS_DARK = `
.svc{width:100%;height:auto;overflow:visible;font-family:ui-sans-serif,system-ui,sans-serif;--up:#22c55e;--down:#f87171;--accent:#34d399;--blue:#60a5fa;--amber:#fbbf24;--purple:#c084fc;--muted:#a1a1aa;--grid:rgba(255,255,255,.08);--text:#e4e4e7;--text-2:#a1a1aa;--halo:#18181b}
.svc .t-up{--t:var(--up)}.svc .t-down{--t:var(--down)}.svc .t-accent{--t:var(--accent)}.svc .t-blue{--t:var(--blue)}.svc .t-amber{--t:var(--amber)}.svc .t-purple{--t:var(--purple)}.svc .t-muted{--t:var(--muted)}
.svc .gr,.svc .ax{stroke:var(--grid);stroke-width:1}
.svc .tk,.svc .xt,.svc .yt{fill:var(--text-2)}
.svc .lt,.svc .pt,.svc .bl{fill:var(--text)}
.svc .pt{font-weight:600}
.svc .wk{stroke:var(--t);stroke-width:1.2}
.svc .bd{fill:var(--t)}
.svc .ln{fill:none;stroke:var(--t);stroke-width:2.2;stroke-linejoin:round;stroke-linecap:round}
.svc .ln.th{stroke-width:1.6}
.svc .ds{stroke-dasharray:6 4}
.svc .ar{fill:var(--t);opacity:.14}
.svc .br{fill:var(--t);opacity:.8}
.svc .bn{fill:var(--t);opacity:.1}
.svc .hl{stroke:var(--t);stroke-width:1.4}
.svc .zn{fill:var(--t);opacity:.12}
.svc .vs{fill:var(--t);opacity:.1}
.svc .sg{stroke:var(--t);stroke-width:2}
.svc .lg{stroke:var(--t);stroke-width:2.5}
.svc .mk{fill:var(--t)}
.svc .lb,.svc .ml{fill:var(--t);font-weight:600}
.svc .lb,.svc .ml,.svc .bl,.svc .pt,.svc .lt{paint-order:stroke;stroke:var(--halo);stroke-width:3px;stroke-linejoin:round}
`;
