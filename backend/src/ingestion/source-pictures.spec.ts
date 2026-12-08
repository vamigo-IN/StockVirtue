import { NewsSourceUsage } from '@prisma/client';
import { publicSources } from '../newsroom/public/public-news.service';
import { parseFeed, parseJsonApi, RawItem } from './feed-parser';
import { IngestService } from './ingest.service';

const rss = (items: string) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>Wire</title>${items}</channel></rss>`;

describe('feed pictures', () => {
  it('reads Media RSS, image enclosures and the first image in the HTML', () => {
    const feed = parseFeed(
      rss(`
<item><title>Media content</title><link>https://wire.example/1</link>
  <media:content medium="image" url="https://img.wire.example/1.jpg" width="1200"/></item>
<item><title>Enclosure</title><link>https://wire.example/2</link>
  <enclosure type="image/jpeg" url="https://img.wire.example/photo/msid-2,imgsize-43446.cms" length="0"/></item>
<item><title>Thumbnail after a video</title><link>https://wire.example/3</link>
  <media:content medium="video" url="https://cdn.wire.example/3.mp4"/>
  <media:thumbnail url="https://img.wire.example/3-thumb.jpg"/></item>
<item><title>Group</title><link>https://wire.example/4</link>
  <media:group><media:content url="https://img.wire.example/4.png"/></media:group></item>
<item><title>In the HTML</title><link>https://wire.example/5</link>
  <description><![CDATA[<p>Text</p><img alt="" src="/pics/5.webp">]]></description></item>
<item><title>Audio only</title><link>https://wire.example/6</link>
  <enclosure type="audio/mpeg" url="https://cdn.wire.example/6.mp3"/></item>
`),
    );
    expect(feed.items.map((i) => i.image)).toEqual([
      'https://img.wire.example/1.jpg',
      'https://img.wire.example/photo/msid-2,imgsize-43446.cms',
      'https://img.wire.example/3-thumb.jpg',
      'https://img.wire.example/4.png',
      '/pics/5.webp',
      null,
    ]);
  });

  it('reads Atom enclosure links, XHTML images and JSON fields', () => {
    const atom = parseFeed(`<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
<entry><title>One</title><id>1</id><link href="https://a.example/1"/>
  <link rel="enclosure" type="image/png" href="https://a.example/1.png"/></entry>
<entry><title>Two</title><id>2</id><link href="https://a.example/2"/>
  <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Hi</p><img src="https://a.example/2.jpg"/></div></content></entry>
</feed>`);
    expect(atom.items.map((i) => i.image)).toEqual([
      'https://a.example/1.png',
      'https://a.example/2.jpg',
    ]);
    const json = parseJsonApi(
      JSON.stringify({
        data: [
          {
            headline: 'H',
            link: 'https://j.example/1',
            pic: { src: 'https://j.example/1.jpg' },
          },
        ],
      }),
      {
        itemsPath: 'data',
        fields: { title: 'headline', url: 'link', image: 'pic.src' },
      },
    );
    expect(json.items[0].image).toBe('https://j.example/1.jpg');
  });

  it('keeps a picture only from a licensed full-text source that allows pictures', () => {
    const raw: RawItem = {
      id: 'x',
      title: 'Story',
      url: 'https://wire.example/news/1?utm_source=rss',
      publishedAt: null,
      summary: 'Summary',
      content: 'Full text',
      image: '/pics/1.jpg?w=1200',
      author: null,
      categories: [],
    };
    const normalise = (usage: NewsSourceUsage, pictures: boolean) =>
      IngestService.prototype.normalise.call(
        null,
        raw,
        usage,
        'https://wire.example/feed',
        pictures,
      )?.imageUrl;
    expect(normalise(NewsSourceUsage.FULL_TEXT, true)).toBe(
      'https://wire.example/pics/1.jpg?w=1200',
    );
    expect(normalise(NewsSourceUsage.FULL_TEXT, false)).toBeNull();
    expect(normalise(NewsSourceUsage.SUMMARY, true)).toBeNull();
    expect(normalise(NewsSourceUsage.HEADLINE_ONLY, true)).toBeNull();
    expect(
      IngestService.prototype.normalise.call(
        null,
        { ...raw, image: 'javascript:alert(1)' },
        NewsSourceUsage.FULL_TEXT,
        null,
        true,
      )?.imageUrl,
    ).toBeNull();
  });
});

describe('public source credits', () => {
  it('names the sources without linking them', () => {
    expect(
      publicSources([
        { name: 'PTI', url: 'https://wire.example/1', note: 'Published 3 Nov' },
        { name: '  ', url: 'https://x.example' },
        { url: 'https://y.example' },
        'junk',
      ]),
    ).toEqual([{ name: 'PTI', note: 'Published 3 Nov' }]);
  });
});
