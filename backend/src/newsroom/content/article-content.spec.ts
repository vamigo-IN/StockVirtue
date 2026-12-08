import {
  ContentError,
  HIGHLIGHT_COLORS,
  normalizeDoc,
  plainText,
  readingMinutes,
  renderBlocks,
  renderHtml,
  RenderContext,
  safeHref,
  TEXT_ALIGNS,
  TEXT_COLORS,
} from './article-content';

const MEDIA_ID = '11111111-2222-4333-8444-555555555555';
const RELATED_ID = '66666666-7777-4888-8999-aaaaaaaaaaaa';

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (t: string, marks?: unknown[]) => ({
  type: 'text',
  text: t,
  ...(marks ? { marks } : {}),
});

const ctx: RenderContext = {
  media: new Map([
    [
      MEDIA_ID,
      {
        url: 'https://media.example/a.jpg',
        width: 1600,
        height: 900,
        variants: [{ url: 'https://media.example/a-480.webp', width: 480 }],
      },
    ],
  ]),
  related: new Map([
    [RELATED_ID, { title: 'Nifty <hits> high', slug: 'nifty-hits-high' }],
  ]),
  articleBase: '/news',
};

describe('article content allowlist', () => {
  it('keeps allowed structure and drops unknown attributes', () => {
    const out = normalizeDoc(
      doc(
        {
          type: 'heading',
          attrs: { level: 1, style: 'color:red' },
          content: [text('Markets')],
        },
        {
          type: 'paragraph',
          attrs: { class: 'x', onclick: 'alert(1)' },
          content: [text('Hi', [{ type: 'bold' }, { type: 'bold' }])],
        },
      ),
    );
    expect(out.doc).toEqual(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [text('Markets')] },
        { type: 'paragraph', content: [text('Hi', [{ type: 'bold' }])] },
      ),
    );
  });

  it('refuses unknown nodes, marks and misplaced blocks', () => {
    expect(() =>
      normalizeDoc(doc({ type: 'iframe', attrs: { src: 'https://evil' } })),
    ).toThrow(ContentError);
    expect(() => normalizeDoc(doc(p(text('x', [{ type: 'script' }]))))).toThrow(
      ContentError,
    );
    expect(() =>
      normalizeDoc(doc({ type: 'listItem', content: [p(text('x'))] })),
    ).toThrow(ContentError);
    expect(() =>
      normalizeDoc(doc(p({ type: 'image', attrs: { mediaId: MEDIA_ID } }))),
    ).toThrow(ContentError);
    expect(() => normalizeDoc({ type: 'paragraph' })).toThrow(ContentError);
    expect(() =>
      normalizeDoc(doc({ type: 'bulletList', content: [] })),
    ).toThrow(ContentError);
  });

  it('turns unsafe links into plain text', () => {
    const out = normalizeDoc(
      doc(
        p(
          text('bad', [
            { type: 'link', attrs: { href: 'javascript:alert(1)' } },
          ]),
          text('proto', [
            { type: 'link', attrs: { href: '//evil.example/x' } },
          ]),
          text('ok', [
            {
              type: 'link',
              attrs: { href: 'https://nseindia.com/a', target: '_self' },
            },
          ]),
        ),
      ),
    );
    const [bad, proto, ok] = out.doc.content![0].content!;
    expect(bad.marks).toBeUndefined();
    expect(proto.marks).toBeUndefined();
    expect(ok.marks).toEqual([
      { type: 'link', attrs: { href: 'https://nseindia.com/a' } },
    ]);
    expect(safeHref('data:text/html,<b>')).toBeNull();
    expect(safeHref('/news/x')).toBe('/news/x');
    expect(safeHref('mailto:desk@stockvirtue.com')).toBe(
      'mailto:desk@stockvirtue.com',
    );
  });

  it('only embeds YouTube and Vimeo videos with well-formed ids', () => {
    expect(
      normalizeDoc(
        doc({
          type: 'video',
          attrs: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' },
        }),
      ).doc.content![0],
    ).toEqual({
      type: 'video',
      attrs: { provider: 'youtube', videoId: 'dQw4w9WgXcQ', caption: '' },
    });
    expect(() =>
      normalizeDoc(
        doc({ type: 'video', attrs: { provider: 'evil', videoId: 'x' } }),
      ),
    ).toThrow(ContentError);
    expect(() =>
      normalizeDoc(
        doc({
          type: 'video',
          attrs: { provider: 'youtube', videoId: '"><script>' },
        }),
      ),
    ).toThrow(ContentError);
  });

  it('collects referenced images and related articles', () => {
    const out = normalizeDoc(
      doc(
        {
          type: 'image',
          attrs: { mediaId: MEDIA_ID, alt: 'Chart', src: 'https://evil/x.png' },
        },
        {
          type: 'relatedArticle',
          attrs: { articleId: RELATED_ID, title: 'spoofed' },
        },
      ),
    );
    expect(out.mediaIds).toEqual([MEDIA_ID]);
    expect(out.relatedIds).toEqual([RELATED_ID]);
    // The client's src and title are never kept; the server fills them in.
    expect(out.doc.content![0].attrs).toEqual({
      mediaId: MEDIA_ID,
      alt: 'Chart',
      caption: '',
      credit: '',
    });
    expect(out.doc.content![1].attrs).toEqual({ articleId: RELATED_ID });
  });

  it('keeps palette text colours and highlights, and drops any other colour', () => {
    const out = normalizeDoc(
      doc(
        p(
          text('blue', [
            { type: 'textColor', attrs: { color: 'blue', style: 'x' } },
          ]),
          text('yellow', [{ type: 'highlight', attrs: { color: 'yellow' } }]),
          text('both', [
            { type: 'bold' },
            { type: 'textColor', attrs: { color: 'gray' } },
            { type: 'highlight', attrs: { color: 'green' } },
          ]),
          text('hex', [{ type: 'textColor', attrs: { color: '#ff0000' } }]),
          text('css', [
            {
              type: 'textColor',
              attrs: { color: 'red;background:url(x)' },
            },
          ]),
          text('case', [{ type: 'textColor', attrs: { color: 'Blue' } }]),
          // A highlight-only name is not a text colour, and the reverse.
          text('cross', [
            { type: 'textColor', attrs: { color: 'yellow' } },
            { type: 'highlight', attrs: { color: 'gray' } },
          ]),
          text('none', [{ type: 'highlight' }, { type: 'textColor' }]),
          text('obj', [{ type: 'highlight', attrs: { color: { v: 1 } } }]),
          text('twice', [
            { type: 'textColor', attrs: { color: 'red' } },
            { type: 'textColor', attrs: { color: 'purple' } },
          ]),
        ),
      ),
    );
    const runs = out.doc.content![0].content!;
    expect(runs.map((r) => [r.text, r.marks])).toEqual([
      ['blue', [{ type: 'textColor', attrs: { color: 'blue' } }]],
      ['yellow', [{ type: 'highlight', attrs: { color: 'yellow' } }]],
      [
        'both',
        [
          { type: 'bold' },
          { type: 'textColor', attrs: { color: 'gray' } },
          { type: 'highlight', attrs: { color: 'green' } },
        ],
      ],
      ['hex', undefined],
      ['css', undefined],
      ['case', undefined],
      ['cross', undefined],
      ['none', undefined],
      ['obj', undefined],
      ['twice', [{ type: 'textColor', attrs: { color: 'red' } }]],
    ]);
    for (const color of TEXT_COLORS) {
      expect(
        normalizeDoc(doc(p(text('x', [{ type: 'textColor', attrs: { color } }]))))
          .doc.content![0].content![0].marks,
      ).toEqual([{ type: 'textColor', attrs: { color } }]);
    }
    for (const color of HIGHLIGHT_COLORS) {
      expect(
        normalizeDoc(doc(p(text('x', [{ type: 'highlight', attrs: { color } }]))))
          .doc.content![0].content![0].marks,
      ).toEqual([{ type: 'highlight', attrs: { color } }]);
    }
    // Other formatting from Word or the web (Tiptap's Color/TextStyle) is refused.
    expect(() =>
      normalizeDoc(
        doc(p(text('x', [{ type: 'textStyle', attrs: { color: '#f00' } }]))),
      ),
    ).toThrow(ContentError);
  });

  it('keeps centre, right and justify on paragraphs and headings only', () => {
    const para = (textAlign: unknown) => ({
      type: 'paragraph',
      attrs: { textAlign },
      content: [text('x')],
    });
    const out = normalizeDoc(
      doc(
        para('center'),
        para('right'),
        para('justify'),
        para('left'), // the default: stored as nothing
        para('start'),
        para('CENTER'),
        para('center;color:red'),
        para(7),
        para(null),
        {
          type: 'heading',
          attrs: { level: 2, textAlign: 'right' },
          content: [text('H')],
        },
        {
          type: 'heading',
          attrs: { level: 4, textAlign: 'left' },
          content: [text('H')],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              attrs: { textAlign: 'center' },
              content: [para('center')],
            },
          ],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  attrs: { textAlign: 'right' },
                  content: [para('right')],
                },
              ],
            },
          ],
        },
        { type: 'horizontalRule', attrs: { textAlign: 'center' } },
      ),
    );
    const c = out.doc.content!;
    expect(c.slice(0, 9).map((n) => n.attrs)).toEqual([
      { textAlign: 'center' },
      { textAlign: 'right' },
      { textAlign: 'justify' },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(c[9].attrs).toEqual({ level: 2, textAlign: 'right' });
    expect(c[10].attrs).toEqual({ level: 4 });
    // Paragraphs inside lists and tables keep theirs; the containers never get one.
    const item = c[11].content![0];
    expect(item.attrs).toBeUndefined();
    expect(item.content![0].attrs).toEqual({ textAlign: 'center' });
    const cell = c[12].content![0].content![0];
    expect(cell.attrs).toEqual({ colspan: 1, rowspan: 1, colwidth: null });
    expect(cell.content![0].attrs).toEqual({ textAlign: 'right' });
    expect(c[13]).toEqual({ type: 'horizontalRule' });
    expect([...TEXT_ALIGNS]).toEqual(['center', 'right', 'justify']);
  });

  it('leaves the plain text, and so search and reading time, unchanged by formatting', () => {
    const plain = normalizeDoc(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [text('Title')] },
        p(text('One two '), text('three')),
      ),
    ).doc;
    const formatted = normalizeDoc(
      doc(
        {
          type: 'heading',
          attrs: { level: 2, textAlign: 'center' },
          content: [
            text('Title', [{ type: 'textColor', attrs: { color: 'red' } }]),
          ],
        },
        {
          type: 'paragraph',
          attrs: { textAlign: 'justify' },
          content: [
            text('One two ', [{ type: 'highlight', attrs: { color: 'blue' } }]),
            text('three', [{ type: 'textColor', attrs: { color: 'green' } }]),
          ],
        },
      ),
    ).doc;
    expect(plainText(formatted)).toBe(plainText(plain));
    expect(plainText(formatted)).toBe('Title\nOne two three');
  });

  it('stops oversized documents', () => {
    const huge = doc(...Array.from({ length: 25_000 }, () => p(text('x'))));
    expect(() => normalizeDoc(huge)).toThrow(ContentError);
  });
});

describe('article HTML rendering', () => {
  it('escapes text and attributes', () => {
    const html = renderHtml(
      normalizeDoc(doc(p(text('<script>alert("x")</script> & co')))).doc,
      ctx,
    );
    expect(html).toBe(
      '<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co</p>',
    );
  });

  it('marks external links nofollow and opens them in a new tab', () => {
    const html = renderHtml(
      normalizeDoc(
        doc(
          p(
            text('NSE', [
              { type: 'link', attrs: { href: 'https://www.nseindia.com/' } },
            ]),
            text(' and '),
            text('us', [
              { type: 'bold' },
              {
                type: 'link',
                attrs: { href: 'https://stockvirtue.com/news/a' },
              },
            ]),
          ),
        ),
      ).doc,
      ctx,
    );
    expect(html).toContain(
      '<a href="https://www.nseindia.com/" target="_blank" rel="noopener noreferrer nofollow">NSE</a>',
    );
    expect(html).toContain(
      '<strong><a href="https://stockvirtue.com/news/a">us</a></strong>',
    );
  });

  it('renders images from the media library, related cards, callouts, tables and videos', () => {
    const html = renderHtml(
      normalizeDoc(
        doc(
          {
            type: 'image',
            attrs: {
              mediaId: MEDIA_ID,
              alt: 'Nifty "chart"',
              caption: 'Nifty today',
              credit: 'NSE',
            },
          },
          {
            type: 'callout',
            attrs: { tone: 'takeaway' },
            content: [p(text('Key point'))],
          },
          { type: 'relatedArticle', attrs: { articleId: RELATED_ID } },
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableHeader',
                    attrs: { colspan: 2 },
                    content: [p(text('Index'))],
                  },
                ],
              },
            ],
          },
          {
            type: 'video',
            attrs: {
              provider: 'vimeo',
              videoId: '76979871',
              caption: 'Explainer',
            },
          },
        ),
      ).doc,
      ctx,
    );
    expect(html).toContain(
      '<img src="https://media.example/a.jpg" alt="Nifty &quot;chart&quot;" width="1600" height="900" srcset="https://media.example/a-480.webp 480w, https://media.example/a.jpg 1600w"',
    );
    expect(html).toContain(
      '<figcaption>Nifty today <span class="sv-credit">NSE</span></figcaption>',
    );
    expect(html).toContain(
      '<aside class="sv-callout sv-callout-takeaway" role="note"><p>Key point</p></aside>',
    );
    expect(html).toContain(
      '<a href="/news/nifty-hits-high">Nifty &lt;hits&gt; high</a>',
    );
    expect(html).toContain('<th colspan="2"><p>Index</p></th>');
    expect(html).toContain(
      'src="https://player.vimeo.com/video/76979871?dnt=1"',
    );
    expect(html).not.toMatch(/<script|onerror|onclick|style=/i);
  });

  it('renders alignment, text colour and highlight as data attributes only', () => {
    const html = renderHtml(
      normalizeDoc(
        doc(
          {
            type: 'heading',
            attrs: { level: 3, textAlign: 'center' },
            content: [text('Centred')],
          },
          {
            type: 'paragraph',
            attrs: { textAlign: 'justify' },
            content: [
              text('Up ', [
                { type: 'bold' },
                { type: 'textColor', attrs: { color: 'green' } },
              ]),
              text('marked', [{ type: 'highlight', attrs: { color: 'yellow' } }]),
              text(' link', [
                { type: 'link', attrs: { href: 'https://www.nseindia.com/' } },
                { type: 'textColor', attrs: { color: 'blue' } },
                { type: 'highlight', attrs: { color: 'purple' } },
              ]),
            ],
          },
          p(text('Plain')),
        ),
      ).doc,
      ctx,
    );
    expect(html).toBe(
      '<h3 data-text-align="center">Centred</h3>' +
        '<p data-text-align="justify"><strong><span data-text-color="green">Up </span></strong>' +
        '<mark data-highlight="yellow">marked</mark>' +
        '<a href="https://www.nseindia.com/" target="_blank" rel="noopener noreferrer nofollow"><span data-text-color="blue"><mark data-highlight="purple"> link</mark></span></a></p>' +
        '<p>Plain</p>',
    );
    expect(html).not.toMatch(/style=|#[0-9a-f]{3,6}\b/i);
  });

  it('keeps the formatting in the HTML runs between widgets', () => {
    const blocks = renderBlocks(
      normalizeDoc(
        doc(
          {
            type: 'paragraph',
            attrs: { textAlign: 'right' },
            content: [
              text('Before', [{ type: 'textColor', attrs: { color: 'pink' } }]),
            ],
          },
          {
            type: 'marketWidget',
            attrs: {
              widget: 'risk_disclaimer',
              v: 1,
              config: { variant: 'general' },
            },
          },
          p(text('After', [{ type: 'highlight', attrs: { color: 'red' } }])),
        ),
      ).doc,
      ctx,
    );
    expect(blocks.map((b) => b.type)).toEqual(['html', 'widget', 'html']);
    expect(blocks[0]).toEqual({
      type: 'html',
      html: '<p data-text-align="right"><span data-text-color="pink">Before</span></p>',
    });
    expect(blocks[2]).toEqual({
      type: 'html',
      html: '<p><mark data-highlight="red">After</mark></p>',
    });
  });

  it('never renders a colour or alignment that is not on the lists', () => {
    // renderHtml is only ever given normalized documents; it still checks.
    const html = renderHtml(
      doc({
        type: 'paragraph',
        attrs: { textAlign: '"><script>' },
        content: [
          text('x', [
            { type: 'textColor', attrs: { color: '"onmouseover="alert(1)' } },
            { type: 'highlight', attrs: { color: 'url(x)' } },
          ]),
        ],
      }) as Parameters<typeof renderHtml>[0],
      ctx,
    );
    expect(html).toBe('<p>x</p>');
  });

  it('extracts plain text and estimates reading time', () => {
    const d = normalizeDoc(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [text('Title')] },
        p(text('One two'), { type: 'hardBreak' }, text('three')),
      ),
    ).doc;
    expect(plainText(d)).toBe('Title\nOne two\nthree');
    expect(readingMinutes('word '.repeat(1000))).toBe(5);
    expect(readingMinutes('')).toBe(1);
  });
});
