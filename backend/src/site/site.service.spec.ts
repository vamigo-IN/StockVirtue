import {
  changedSettings,
  CODE_FIELDS,
  PublicSiteSettings,
} from './site.service';

const base: PublicSiteSettings = {
  siteTitle: 'StockVirtue',
  siteDescription: '',
  contactEmail: '',
  playStoreUrl: '',
  social: { twitter: '@sv' },
  headCode: '',
  bodyStartCode: '',
  bodyEndCode: '',
};

describe('site settings change detection', () => {
  it('reports only the fields that differ', () => {
    expect(changedSettings(base, { ...base })).toEqual([]);
    expect(
      changedSettings(base, { ...base, siteTitle: 'News', bodyEndCode: '<b>' }),
    ).toEqual(['siteTitle', 'bodyEndCode']);
  });

  it('compares social links by value, not by object identity', () => {
    expect(
      changedSettings(base, { ...base, social: { twitter: '@sv' } }),
    ).toEqual([]);
    expect(
      changedSettings(base, { ...base, social: { twitter: '@sv2' } }),
    ).toEqual(['social']);
  });

  it('treats every raw-HTML block as code injection', () => {
    expect([...CODE_FIELDS].sort()).toEqual(
      ['bodyEndCode', 'bodyStartCode', 'headCode'].sort(),
    );
  });
});
