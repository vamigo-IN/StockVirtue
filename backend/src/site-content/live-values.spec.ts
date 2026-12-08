// LOCAL TEST FILE (W7 M7.2, addendum §4.2, §10.1 "live-values.spec.ts"): run it, never stage it.
// The expected values were computed on 5 Nov 2026 by the website's own
// privacyContact() (web/src/lib/settings.ts) and optionalServices()
// (web/src/lib/consent-services.ts), each fixture's config first passed
// through the API's readConfig, as the web receives it (45.6 days arrive as 46).
import { PrivacyService } from '../privacy/privacy.service';
import { readConfig } from '../site/site-config';
import { LegalRecordService } from './legal-record.service';
import { optionalServices, privacyContact, publicSiteUrl, resolveAll, SITE } from './live-values';

/** fixture name → { row (the settings row as stored), expected (the web's privacyContact) } */
const CONTACTS: Record<string, { row: { contactEmail: string; config: unknown }; expected: unknown }> = {
  "empty": {
    "row": {
      "contactEmail": "",
      "config": {}
    },
    "expected": {
      "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
      "postalAddress": "",
      "name": "",
      "email": "support@stockvirtue.com",
      "phone": "",
      "responseDays": 30
    }
  },
  "officerNoName": {
    "row": {
      "contactEmail": "hello@stockvirtue.test",
      "config": {
        "privacy": {
          "legalName": "",
          "postalAddress": "",
          "officerName": "",
          "officerEmail": "dpo@stockvirtue.test",
          "officerPhone": "+91 98765 43210",
          "responseDays": 30
        }
      }
    },
    "expected": {
      "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
      "postalAddress": "",
      "name": "",
      "email": "dpo@stockvirtue.test",
      "phone": "+91 98765 43210",
      "responseDays": 30
    }
  },
  "contactOnly": {
    "row": {
      "contactEmail": "hello@stockvirtue.test",
      "config": {
        "privacy": {
          "legalName": "",
          "postalAddress": "",
          "officerName": "",
          "officerEmail": "",
          "officerPhone": "",
          "responseDays": 30
        }
      }
    },
    "expected": {
      "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
      "postalAddress": "",
      "name": "",
      "email": "hello@stockvirtue.test",
      "phone": "",
      "responseDays": 30
    }
  },
  "full": {
    "row": {
      "contactEmail": "hello@stockvirtue.test",
      "config": {
        "privacy": {
          "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
          "postalAddress": "Pune, Maharashtra",
          "officerName": "Ravi Menon",
          "officerEmail": "grievance@stockvirtue.test",
          "officerPhone": "+91 98765 43210",
          "responseDays": 30
        }
      }
    },
    "expected": {
      "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
      "postalAddress": "Pune, Maharashtra",
      "name": "Ravi Menon",
      "email": "grievance@stockvirtue.test",
      "phone": "+91 98765 43210",
      "responseDays": 30
    }
  },
  "days0": {
    "row": {
      "contactEmail": "",
      "config": {
        "privacy": {
          "legalName": "",
          "postalAddress": "",
          "officerName": "",
          "officerEmail": "",
          "officerPhone": "",
          "responseDays": 0
        }
      }
    },
    "expected": {
      "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
      "postalAddress": "",
      "name": "",
      "email": "support@stockvirtue.com",
      "phone": "",
      "responseDays": 30
    }
  },
  "days45_6": {
    "row": {
      "contactEmail": "",
      "config": {
        "privacy": {
          "legalName": "",
          "postalAddress": "",
          "officerName": "",
          "officerEmail": "",
          "officerPhone": "",
          "responseDays": 45.6
        }
      }
    },
    "expected": {
      "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
      "postalAddress": "",
      "name": "",
      "email": "support@stockvirtue.com",
      "phone": "",
      "responseDays": 46
    }
  },
  "days120": {
    "row": {
      "contactEmail": "",
      "config": {
        "privacy": {
          "legalName": "",
          "postalAddress": "",
          "officerName": "",
          "officerEmail": "",
          "officerPhone": "",
          "responseDays": 120
        }
      }
    },
    "expected": {
      "legalName": "Vamigo Media (OPC) Pvt. Ltd.",
      "postalAddress": "",
      "name": "",
      "email": "support@stockvirtue.com",
      "phone": "",
      "responseDays": 90
    }
  }
};

/** [mask, analytics, advertising]: bit 0 GA4, 1 GTM, 2 Clarity, 3 Meta Pixel, 4 AdSense client, 5 autoAds */
const SERVICES: [number, string[], string[]][] = [
  [0,[],[]],
  [1,["Google Analytics"],[]],
  [2,["Google Tag Manager"],[]],
  [3,["Google Analytics","Google Tag Manager"],[]],
  [4,["Microsoft Clarity"],[]],
  [5,["Google Analytics","Microsoft Clarity"],[]],
  [6,["Google Tag Manager","Microsoft Clarity"],[]],
  [7,["Google Analytics","Google Tag Manager","Microsoft Clarity"],[]],
  [8,[],["Meta Pixel"]],
  [9,["Google Analytics"],["Meta Pixel"]],
  [10,["Google Tag Manager"],["Meta Pixel"]],
  [11,["Google Analytics","Google Tag Manager"],["Meta Pixel"]],
  [12,["Microsoft Clarity"],["Meta Pixel"]],
  [13,["Google Analytics","Microsoft Clarity"],["Meta Pixel"]],
  [14,["Google Tag Manager","Microsoft Clarity"],["Meta Pixel"]],
  [15,["Google Analytics","Google Tag Manager","Microsoft Clarity"],["Meta Pixel"]],
  [16,[],[]],
  [17,["Google Analytics"],[]],
  [18,["Google Tag Manager"],[]],
  [19,["Google Analytics","Google Tag Manager"],[]],
  [20,["Microsoft Clarity"],[]],
  [21,["Google Analytics","Microsoft Clarity"],[]],
  [22,["Google Tag Manager","Microsoft Clarity"],[]],
  [23,["Google Analytics","Google Tag Manager","Microsoft Clarity"],[]],
  [24,[],["Meta Pixel"]],
  [25,["Google Analytics"],["Meta Pixel"]],
  [26,["Google Tag Manager"],["Meta Pixel"]],
  [27,["Google Analytics","Google Tag Manager"],["Meta Pixel"]],
  [28,["Microsoft Clarity"],["Meta Pixel"]],
  [29,["Google Analytics","Microsoft Clarity"],["Meta Pixel"]],
  [30,["Google Tag Manager","Microsoft Clarity"],["Meta Pixel"]],
  [31,["Google Analytics","Google Tag Manager","Microsoft Clarity"],["Meta Pixel"]],
  [32,[],[]],
  [33,["Google Analytics"],[]],
  [34,["Google Tag Manager"],[]],
  [35,["Google Analytics","Google Tag Manager"],[]],
  [36,["Microsoft Clarity"],[]],
  [37,["Google Analytics","Microsoft Clarity"],[]],
  [38,["Google Tag Manager","Microsoft Clarity"],[]],
  [39,["Google Analytics","Google Tag Manager","Microsoft Clarity"],[]],
  [40,[],["Meta Pixel"]],
  [41,["Google Analytics"],["Meta Pixel"]],
  [42,["Google Tag Manager"],["Meta Pixel"]],
  [43,["Google Analytics","Google Tag Manager"],["Meta Pixel"]],
  [44,["Microsoft Clarity"],["Meta Pixel"]],
  [45,["Google Analytics","Microsoft Clarity"],["Meta Pixel"]],
  [46,["Google Tag Manager","Microsoft Clarity"],["Meta Pixel"]],
  [47,["Google Analytics","Google Tag Manager","Microsoft Clarity"],["Meta Pixel"]],
  [48,[],["Google AdSense"]],
  [49,["Google Analytics"],["Google AdSense"]],
  [50,["Google Tag Manager"],["Google AdSense"]],
  [51,["Google Analytics","Google Tag Manager"],["Google AdSense"]],
  [52,["Microsoft Clarity"],["Google AdSense"]],
  [53,["Google Analytics","Microsoft Clarity"],["Google AdSense"]],
  [54,["Google Tag Manager","Microsoft Clarity"],["Google AdSense"]],
  [55,["Google Analytics","Google Tag Manager","Microsoft Clarity"],["Google AdSense"]],
  [56,[],["Google AdSense","Meta Pixel"]],
  [57,["Google Analytics"],["Google AdSense","Meta Pixel"]],
  [58,["Google Tag Manager"],["Google AdSense","Meta Pixel"]],
  [59,["Google Analytics","Google Tag Manager"],["Google AdSense","Meta Pixel"]],
  [60,["Microsoft Clarity"],["Google AdSense","Meta Pixel"]],
  [61,["Google Analytics","Microsoft Clarity"],["Google AdSense","Meta Pixel"]],
  [62,["Google Tag Manager","Microsoft Clarity"],["Google AdSense","Meta Pixel"]],
  [63,["Google Analytics","Google Tag Manager","Microsoft Clarity"],["Google AdSense","Meta Pixel"]],
];

function servicesConfig(mask: number) {
  const b = (i: number) => !!(mask & (1 << i));
  return {
    analytics: { ga4Id: b(0) ? 'G-TEST12345' : '', gtmId: b(1) ? 'GTM-ABCD123' : '', clarityId: b(2) ? 'abcdef1234' : '', metaPixelId: b(3) ? '1234567890' : '' },
    ads: { adsenseClient: b(4) ? 'ca-pub-0000000000000000' : '', autoAds: b(5), adsTxt: '', withoutConsent: 'non_personalised' },
  };
}

describe("live values (W7 §4.2): the API resolver equals the website's", () => {
  it.each(Object.keys(CONTACTS))('privacyContact: %s', (name) => {
    const { row, expected } = CONTACTS[name];
    expect(privacyContact(row)).toEqual(expected);
  });

  it.each(Object.keys(CONTACTS))("PrivacyService.contact() (GET /v1/privacy) gives the same values: %s", async (name) => {
    const { row } = CONTACTS[name];
    const prisma = { siteSetting: { findUnique: async () => row } };
    const c = await new PrivacyService(prisma as never, {} as never, {} as never).contact();
    const mine = privacyContact(row);
    expect({
      legalName: c.legalName,
      postalAddress: c.postalAddress,
      name: c.officerName,
      email: c.officerEmail,
      phone: c.officerPhone,
      responseDays: c.responseDays,
    }).toEqual(mine);
  });

  it.each(SERVICES)('optionalServices: combination %i', (mask, analytics, advertising) => {
    expect(optionalServices(readConfig(servicesConfig(mask)))).toEqual({ analytics, advertising });
  });

  it('cookies.servicesInUse joins analytics, then advertising, with ", "', () => {
    const v = resolveAll({ contactEmail: '', config: servicesConfig(0b111111) }, SITE.url);
    expect(v['cookies.servicesInUse']).toBe('Google Analytics, Google Tag Manager, Microsoft Clarity, Google AdSense, Meta Pixel');
    expect(resolveAll({ contactEmail: '', config: {} }, SITE.url)['cookies.servicesInUse']).toBe('');
  });

  it('the response days arrive clamped and rounded (0 → 30, 45.6 → 46, 120 → 90)', () => {
    const days = (d: number) => resolveAll({ contactEmail: '', config: { privacy: { responseDays: d } } }, SITE.url)['privacy.responseDays'];
    expect([days(0), days(45.6), days(120)]).toEqual(['30', '46', '90']);
  });

  it('contact.email is the contact address, else the site email', () => {
    expect(resolveAll({ contactEmail: 'hello@stockvirtue.test', config: {} }, SITE.url)['contact.email']).toBe('hello@stockvirtue.test');
    expect(resolveAll({ contactEmail: '', config: {} }, SITE.url)['contact.email']).toBe(SITE.email);
    expect(resolveAll(null, SITE.url)['contact.email']).toBe(SITE.email);
  });

  describe('site.url: PUBLIC_SITE_URL or https://stockvirtue.com, never the portal origin', () => {
    const legal = (publicUrl: string) =>
      new LegalRecordService({} as never, {} as never, { get: () => ({ publicUrl, adminKey: 'k', revalidateUrl: 'http://localhost:3101/api/revalidate' }) } as never);
    it("defaults to the website's own address", () => {
      expect(legal('').siteUrl()).toBe('https://stockvirtue.com');
      expect(publicSiteUrl(undefined)).toBe('https://stockvirtue.com');
    });
    it('uses PUBLIC_SITE_URL, without a trailing slash', () => {
      expect(legal('https://staging.stockvirtue.com/').siteUrl()).toBe('https://staging.stockvirtue.com');
    });
    it('ignores a value that is not an http(s) address', () => {
      expect(publicSiteUrl('ftp://x.example')).toBe('https://stockvirtue.com');
      expect(publicSiteUrl('not a url')).toBe('https://stockvirtue.com');
    });
    it('is not taken from the portal or the API address', () => {
      const v = resolveAll({ contactEmail: '', config: {} }, legal('').siteUrl());
      expect(v['site.url']).toBe('https://stockvirtue.com');
    });
  });

  it("notice.version is the revision's own version, never a setting", () => {
    expect(resolveAll({ contactEmail: '', config: {} }, SITE.url, '2026-11')['notice.version']).toBe('2026-11');
    expect(resolveAll({ contactEmail: '', config: {} }, SITE.url)['notice.version']).toBe('');
  });
});
