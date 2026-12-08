// LOCAL TEST FILE (W7 M7.2, addendum §6.3, §10.1 "chrome.spec.ts"): run it, never stage it.
import { serveChrome, type StoredChrome } from './chrome-links';
import { CHROME, PRIMARY_WIDTH_BUDGET_PX, primaryWidth } from './schemas/chrome';
import { newContext, validateContent, type ValidationContext } from './schemas/fields';
import { SiteContentService } from './site-content.service';

const SITE = 'https://stockvirtue.com';
const PAGE_ID = '7f1c2a9e-3b4d-4e5f-8a6b-9c0d1e2f3a4b';

/** The web's built-in chrome (web/src/content/site/chrome.ts, from src/lib/nav.ts; dumped 5 Nov 2026). */
const CHROME_DEFAULT = {
  "primary": [
    {
      "id": "news",
      "label": "News",
      "target": {
        "type": "path",
        "path": "/news"
      }
    },
    {
      "id": "news-markets",
      "label": "Markets",
      "target": {
        "type": "path",
        "path": "/news/markets"
      }
    },
    {
      "id": "news-education",
      "label": "Learn",
      "target": {
        "type": "path",
        "path": "/news/education"
      }
    },
    {
      "id": "features",
      "label": "The app",
      "target": {
        "type": "path",
        "path": "/features"
      },
      "alsoCurrentOn": [
        "/download"
      ]
    },
    {
      "id": "about",
      "label": "About",
      "target": {
        "type": "path",
        "path": "/about"
      }
    }
  ],
  "drawerMore": [
    {
      "id": "features",
      "label": "Features",
      "target": {
        "type": "path",
        "path": "/features"
      }
    },
    {
      "id": "download",
      "label": "Download",
      "target": {
        "type": "path",
        "path": "/download"
      }
    },
    {
      "id": "faq",
      "label": "FAQ",
      "target": {
        "type": "path",
        "path": "/faq"
      }
    },
    {
      "id": "contact",
      "label": "Contact",
      "target": {
        "type": "path",
        "path": "/contact"
      }
    }
  ],
  "drawerLegal": [
    {
      "id": "terms",
      "label": "Terms",
      "target": {
        "type": "path",
        "path": "/terms"
      }
    },
    {
      "id": "privacy",
      "label": "Privacy",
      "target": {
        "type": "path",
        "path": "/privacy"
      }
    },
    {
      "id": "disclaimer",
      "label": "Disclaimer",
      "target": {
        "type": "path",
        "path": "/disclaimer"
      }
    }
  ],
  "newsRail": [],
  "footer": {
    "columns": [
      {
        "key": "news",
        "title": "News",
        "links": [
          {
            "id": "news",
            "label": "Front page",
            "target": {
              "type": "path",
              "path": "/news"
            }
          },
          {
            "id": "news-latest",
            "label": "Latest",
            "target": {
              "type": "path",
              "path": "/news/latest"
            }
          },
          {
            "id": "news-markets",
            "label": "Markets",
            "target": {
              "type": "path",
              "path": "/news/markets"
            }
          },
          {
            "id": "news-ipo",
            "label": "IPOs",
            "target": {
              "type": "path",
              "path": "/news/ipo"
            }
          },
          {
            "id": "news-commodities",
            "label": "Commodities",
            "target": {
              "type": "path",
              "path": "/news/commodities"
            }
          },
          {
            "id": "news-education",
            "label": "Learn",
            "target": {
              "type": "path",
              "path": "/news/education"
            }
          },
          {
            "id": "news-feed-xml",
            "label": "RSS feed",
            "target": {
              "type": "path",
              "path": "/news/feed.xml"
            }
          }
        ]
      },
      {
        "key": "app",
        "title": "The app",
        "links": [
          {
            "id": "features",
            "label": "Features",
            "target": {
              "type": "path",
              "path": "/features"
            }
          },
          {
            "id": "download",
            "label": "Download",
            "target": {
              "type": "path",
              "path": "/download"
            }
          },
          {
            "id": "faq",
            "label": "FAQ",
            "target": {
              "type": "path",
              "path": "/faq"
            }
          }
        ]
      },
      {
        "key": "company",
        "title": "Company",
        "links": [
          {
            "id": "about",
            "label": "About us",
            "target": {
              "type": "path",
              "path": "/about"
            }
          },
          {
            "id": "contact",
            "label": "Contact",
            "target": {
              "type": "path",
              "path": "/contact"
            }
          }
        ]
      },
      {
        "key": "legal",
        "title": "Legal",
        "links": [
          {
            "id": "terms",
            "label": "Terms & Conditions",
            "target": {
              "type": "path",
              "path": "/terms"
            }
          },
          {
            "id": "privacy",
            "label": "Privacy notice",
            "target": {
              "type": "path",
              "path": "/privacy"
            }
          },
          {
            "id": "privacy-hi",
            "label": "गोपनीयता सूचना",
            "target": {
              "type": "path",
              "path": "/privacy/hi"
            },
            "lang": "hi"
          },
          {
            "id": "privacy-requests",
            "label": "Privacy requests & grievances",
            "target": {
              "type": "path",
              "path": "/privacy/requests"
            }
          },
          {
            "id": "disclaimer",
            "label": "Risk Disclaimer",
            "target": {
              "type": "path",
              "path": "/disclaimer"
            }
          }
        ]
      }
    ],
    "legalLine": "StockVirtue is an educational stock-market simulator. Every trade uses virtual money — not real funds. Nothing here is investment advice.",
    "newsLine": "News and explainers on Indian and global markets, from the StockVirtue newsroom. For information and learning only: nothing here is investment advice.",
    "notBrokerLine": "StockVirtue is an educational trading simulator, not a broker.",
    "companyTail": "Made in India"
  },
  "notFound": {
    "title": "We can’t find that page",
    "line": "The address may be mistyped, or the page may have moved."
  }
};

type Chrome = typeof CHROME_DEFAULT;
type Link = Chrome['primary'][number];
const clone = (): Chrome => JSON.parse(JSON.stringify(CHROME_DEFAULT)) as Chrome;
const run = (input: unknown): ValidationContext => {
  const c = newContext(SITE, '2026-11-05');
  validateContent(CHROME, input, c);
  return c;
};
const messages = (c: ValidationContext) => c.errors.map((e) => `${e.path}: ${e.message}`).join('\n');
const link = (id: string, label: string, path: string) => ({ id, label, target: { type: 'path', path } }) as Link;

describe('menus and footer (W7 §6.3)', () => {
  it('accepts the web default unchanged (link ids unique per list, not across lists)', () => {
    const c = newContext(SITE, '2026-11-05');
    const value = validateContent(CHROME, CHROME_DEFAULT, c);
    expect(c.errors).toEqual([]);
    expect(value).toEqual(CHROME_DEFAULT);
  });

  it("today's five header labels fit the 768 px budget; \"Markets and IPOs\" five times does not", () => {
    const today = CHROME_DEFAULT.primary.map((l) => l.label);
    const width = primaryWidth(today);
    expect(width).not.toBeNull();
    expect(width as number).toBeLessThanOrEqual(PRIMARY_WIDTH_BUDGET_PX);
    const v = clone();
    v.primary = CHROME_DEFAULT.primary.map((l, i) => link(`item-${i}`, 'Markets and IPOs', l.target.path));
    const c = run(v);
    expect(messages(c)).toMatch(/don't fit the 768 px header/);
    // (16 characters is also over the 14-character label limit)
    expect(c.errors.filter((e) => e.path === 'primary')).toHaveLength(1);
  });

  it('needs exactly one link to /news in the header', () => {
    const none = clone();
    none.primary = none.primary.filter((l) => l.target.path !== '/news');
    none.primary.push(link('faq', 'FAQ', '/faq'));
    expect(messages(run(none))).toMatch(/exactly one link to \/news \(it has 0\)/);
    const two = clone();
    two.primary[1] = link('news-again', 'Stories', '/news#latest');
    expect(messages(run(two))).toMatch(/exactly one link to \/news \(it has 2\)/);
  });

  it('has 3–5 header links', () => {
    const few = clone();
    few.primary = few.primary.slice(0, 2);
    expect(run(few).errors.some((e) => e.path === 'primary')).toBe(true);
    const many = clone();
    many.primary.push(link('faq', 'FAQ', '/faq'));
    expect(run(many).errors.some((e) => e.path === 'primary')).toBe(true);
  });

  it('keeps the footer columns news, app, company, legal, in that order', () => {
    const v = clone();
    const cols = v.footer.columns;
    v.footer.columns = [cols[1], cols[0], cols[2], cols[3]];
    expect(run(v).errors.some((e) => e.path.startsWith('footer.columns[0].key'))).toBe(true);
    const three = clone();
    three.footer.columns = three.footer.columns.slice(0, 3);
    expect(run(three).errors.some((e) => e.path === 'footer.columns')).toBe(true);
  });

  it('keeps /privacy and /terms in the Legal column', () => {
    for (const need of ['/privacy', '/terms']) {
      const v = clone();
      const legal = v.footer.columns[3];
      legal.links = legal.links.filter((l) => l.target.path !== need);
      expect(messages(run(v))).toContain(`must link to ${need}`);
    }
  });

  it('refuses the forbidden labels', () => {
    for (const label of ['English', 'Get it on Google Play']) {
      const v = clone();
      v.drawerMore[0] = { ...v.drawerMore[0], label };
      expect({ label, bad: run(v).errors.some((e) => e.path.startsWith('drawerMore[0]')) }).toEqual({ label, bad: true });
    }
  });

  it('refuses paths that are not pages, and the admin, the API or previews', () => {
    for (const path of ['/no-such-page/deeper', '/admin', '/admin/pages', '/api/v1/site/chrome', '/preview/abc']) {
      const v = clone();
      v.drawerMore[0] = { ...v.drawerMore[0], target: { type: 'path', path } };
      expect({ path, bad: run(v).errors.some((e) => e.path.startsWith('drawerMore[0]')) }).toEqual({ path, bad: true });
    }
  });

  it('refuses a duplicate link id inside one list', () => {
    const v = clone();
    v.drawerMore[1] = { ...v.drawerMore[1], id: v.drawerMore[0].id };
    expect(run(v).errors.some((e) => e.path.startsWith('drawerMore[1]'))).toBe(true);
  });

  it("serves page links resolved to the page's path", async () => {
    const v = clone() as unknown as StoredChrome;
    v.drawerMore = [...(v.drawerMore ?? []), { id: 'refunds', label: 'Refund policy', target: { type: 'page', pageId: PAGE_ID } }];
    const db = { siteContent: { findMany: async () => [{ id: PAGE_ID, slug: 'refund-policy', status: 'LIVE', title: 'Refund policy' }] } };
    const served = await serveChrome(db as never, v);
    const more = served.menus.drawerMore;
    expect(more[more.length - 1]).toMatchObject({ id: 'refunds', href: '/refund-policy' });
    expect(served.menus.primary.map((l) => l.href)).toEqual(CHROME_DEFAULT.primary.map((l) => l.target.path));
  });

  describe('links to custom pages (§6.2)', () => {
    const svc = new SiteContentService(
      {} as never,
      {} as never,
      {} as never,
      { siteUrl: () => SITE } as never,
      { readyIds: async () => new Set<string>() } as never,
    );
    const withPage = (status: string, rows?: unknown[]) => {
      const v = clone() as unknown as StoredChrome;
      v.drawerMore = [...(v.drawerMore ?? []), { id: 'refunds', label: 'Refund policy', target: { type: 'page', pageId: PAGE_ID } }];
      const db = { siteContent: { findMany: async () => rows ?? [{ id: PAGE_ID, slug: 'refund-policy', status, title: 'Refund policy' }] } };
      return { v, db: db as never };
    };

    it('publishing menus that link a page that is not LIVE → 400 page_not_live', async () => {
      const { v, db } = withPage('DRAFT');
      await expect(svc.check('CHROME', 'chrome', v, { forPublish: true, db })).rejects.toMatchObject({
        status: 400,
        response: { code: 'page_not_live' },
      });
    });

    it('a draft may link it, with a warning', async () => {
      const { v, db } = withPage('DRAFT');
      const r = await svc.check('CHROME', 'chrome', v, { db });
      expect(r.warnings.length).toBe(1);
    });

    it('menus linking a LIVE page publish', async () => {
      const { v, db } = withPage('LIVE');
      const r = await svc.check('CHROME', 'chrome', v, { forPublish: true, db });
      expect(r.warnings).toEqual([]);
    });

    it('a missing or archived page is refused', async () => {
      for (const rows of [[], [{ id: PAGE_ID, slug: null, status: 'ARCHIVED', title: 'Refund policy' }]]) {
        const { v, db } = withPage('ARCHIVED', rows);
        await expect(svc.check('CHROME', 'chrome', v, { db })).rejects.toMatchObject({ response: { code: 'invalid_content' } });
      }
    });
  });
});

describe('the news menu (newsRail, 2 Dec 2026)', () => {
  const link = (id: string, label: string, path: string) => ({ id, label, target: { type: 'path', path } });
  const errorsFor = (newsRail: unknown) => {
    const c = newContext(SITE, '2026-12-02');
    validateContent(CHROME, { ...clone(), newsRail }, c);
    return c.errors.filter((e) => e.path.startsWith('newsRail')).map((e) => e.message);
  };

  it('empty (or absent, from before it existed) is the automatic menu', () => {
    expect(errorsFor([])).toEqual([]);
    expect(errorsFor(undefined)).toEqual([]);
  });

  it('a menu of its own keeps exactly one link to /news and no duplicates or urls', () => {
    expect(errorsFor([link('home', 'Home', '/news'), link('markets', 'Markets', '/news/markets')])).toEqual([]);
    expect(errorsFor([link('markets', 'Markets', '/news/markets')])[0]).toMatch(/exactly one link to the news home/);
    expect(errorsFor([link('home', 'Home', '/news'), link('m1', 'Markets', '/news/markets'), link('m2', 'Markets 2', '/news/markets')])).toEqual([
      'Two news menu links go to the same place.',
    ]);
    expect(
      errorsFor([link('home', 'Home', '/news'), { id: 'x', label: 'Out', target: { type: 'url', url: 'https://example.com' } }]).length,
    ).toBeGreaterThan(0);
  });

  it('serves the news menu with hrefs', async () => {
    const served = await serveChrome({ siteContent: { findMany: async () => [] } } as never, {
      ...(clone() as unknown as StoredChrome),
      newsRail: [link('home', 'Home', '/news') as never, { id: 'c', label: 'Economy', target: { type: 'category', slug: 'economy' } }],
    });
    expect(served.menus.newsRail.map((l) => l.href)).toEqual(['/news', '/news/category/economy']);
  });
});
