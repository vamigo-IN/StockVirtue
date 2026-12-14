import type { ReactNode } from 'react';
import type { AcademyChart } from '@/academy/types';
import s from './academy.module.css';

/**
 * A card's text as the admin console writes it (plain text): blank lines
 * part paragraphs, and lines starting "• " or "- " make a list. Nothing
 * else is read as formatting, and nothing is ever HTML.
 */
export function LessonText({ text }: { text: string }) {
  const blocks = text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
        const bullet = /^(?:[•\-–]\s+)/;
        if (lines.length > 0 && lines.every((l) => bullet.test(l))) {
          return (
            <ul key={i} className={s.list}>
              {lines.map((l, j) => (
                <li key={j}>{l.replace(bullet, '')}</li>
              ))}
            </ul>
          );
        }
        // Lines of one paragraph keep their breaks (a worked example's steps).
        const parts: ReactNode[] = [];
        lines.forEach((l, j) => {
          if (j) parts.push(<br key={`b${j}`} />);
          parts.push(l);
        });
        return (
          <p key={i} className={s.para}>
            {parts}
          </p>
        );
      })}
    </>
  );
}

/**
 * Only what the API's chart drawer makes gets in: one <svg> element with
 * shapes and text, nothing that runs or loads. Anything else is shown as
 * its description instead (defence in depth; the API escapes every label).
 */
function safeSvg(svg: string): boolean {
  return (
    svg.startsWith('<svg ') &&
    svg.endsWith('</svg>') &&
    !/<script|<foreignObject|<iframe|<image|<use|\son[a-z]+\s*=|javascript:|href\s*=/i.test(svg)
  );
}

/**
 * A lesson chart: the API's two drawings (computers and tablets; phones,
 * where a wide chart's words would be too small), one shown at a time by
 * CSS, with a caption saying the prices are made up.
 */
export function LessonChart({ chart }: { chart: AcademyChart }) {
  const ok = safeSvg(chart.wide) && safeSvg(chart.narrow);
  return (
    <figure className={s.figure}>
      {ok ? (
        <>
          <div className={s.chartWide} dangerouslySetInnerHTML={{ __html: chart.wide }} />
          <div className={s.chartNarrow} dangerouslySetInnerHTML={{ __html: chart.narrow }} />
        </>
      ) : (
        <p className={s.para}>{chart.alt}</p>
      )}
      <figcaption className={s.caption}>
        Illustrative chart: made-up prices that show the idea, not any real share.
      </figcaption>
    </figure>
  );
}
