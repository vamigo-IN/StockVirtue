import { Fragment, type ReactNode } from 'react';
import { WidgetDataProvider } from '@/components/widgets/data';
import { Widget, WidgetBoundary } from '@/components/widgets/Widget';
import { cn } from '@/lib/utils';
import { splitAfterParagraph } from '@/news/split-html';
import type { ReaderBlock } from '@/news/types';

/** One HTML run's wrapper: the story prose (article-prose.css). */
const PROSE = 'sv-prose prose prose-neutral';

/** The in-story ad place sits after this many paragraphs. */
const INLINE_AFTER = 3;

/** One prose run, split round the in-story slot when it has the paragraphs for it. */
function ProseRun({ html, inline }: { html: string; inline?: ReactNode }) {
  const parts = inline ? splitAfterParagraph(html, INLINE_AFTER) : null;
  if (!parts) {
    // Built and sanitised by the API from the stored story.
    return <div className={cn(PROSE, 'mt-8')} dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return (
    <>
      <div className={cn(PROSE, 'mt-8')} dangerouslySetInnerHTML={{ __html: parts[0] }} />
      {inline}
      <div className={PROSE} dangerouslySetInnerHTML={{ __html: parts[1] }} />
    </>
  );
}

/**
 * A story as blocks (spec §5.12): the server-rendered, sanitised HTML runs
 * and the live widgets between them, in the order the newsroom placed them.
 *
 * - Each HTML run is ONE `.sv-prose` wrapper (Source Serif 18/30, 19/32 from
 *   768 px, at most 34em wide: about 70 characters a line).
 * - Each widget is `<div data-widget="{type}">` with its own error boundary,
 *   all inside one `WidgetDataProvider mode="public"`. Widgets keep their
 *   authored order and use the body column's full width (up to c2–8 at
 *   1280 px, past the prose's 34em).
 * - Content widgets still render on the server, so their text is in the
 *   page for readers without JavaScript and for search engines.
 * - The ad places (portal › Ads): `top` before the text, `inline` after
 *   the third paragraph of the first run that has a paragraph after it
 *   (never at a story's end; none in a short story).
 *
 * `html` is the API's sanitised story HTML (an older story without blocks):
 * one prose run.
 */
export function ArticleBody({
  blocks,
  html,
  top,
  inline,
  className,
}: {
  blocks?: ReaderBlock[];
  html?: string;
  /** Before the text (the "under the picture" ad place). */
  top?: ReactNode;
  /** In the text, after the third paragraph (the in-story ad place). */
  inline?: ReactNode;
  className?: string;
}) {
  if (!blocks?.length) {
    return (
      <div className={className}>
        {top}
        <ProseRun html={html ?? ''} inline={inline} />
      </div>
    );
  }
  // The first run that can take the in-story slot.
  const inlineAt = inline
    ? blocks.findIndex((b) => b.type === 'html' && splitAfterParagraph(b.html, INLINE_AFTER) !== null)
    : -1;
  return (
    <div className={className}>
      {top}
      <WidgetDataProvider mode="public">
        {blocks.map((b, i) =>
          b.type === 'html' ? (
            <Fragment key={i}>
              <ProseRun html={b.html} inline={i === inlineAt ? inline : undefined} />
            </Fragment>
          ) : (
            <div key={i} data-widget={b.widget}>
              <WidgetBoundary>
                <Widget block={b} />
              </WidgetBoundary>
            </div>
          ),
        )}
      </WidgetDataProvider>
    </div>
  );
}
