import { DETAIL_SELECT } from '../public/public-articles';
import {
  SNAPSHOT_SELECT,
  snapshotOf,
  storedSnapshot,
} from './article-versions';

const source = {
  version: 3,
  title: 'Sensex jumps 900 points',
  subtitle: null,
  summary: 'Banks led the rally.',
  slug: 'sensex-jumps-900-points',
  content: { type: 'doc', content: [] },
  contentText: 'HDFC Bank and ICICI Bank rose sharply.',
  categoryId: null,
  authorId: null,
  featuredImageId: null,
  featuredImageCaption: null,
  sectors: ['Banking'],
  seo: {},
  sourceAttribution: [],
  isAiGenerated: false,
  retractionNote: null,
  tags: [{ tagId: 'b' }, { tagId: 'a' }],
  related: [{ relatedId: 'r1' }],
  stocks: [{ exchange: 'NSE', symbol: 'HDFCBANK', isPrimary: true }],
};

describe('article versions after correction notes were retired', () => {
  it('records no correction note in a new snapshot', () => {
    const snap = snapshotOf(source);
    expect(snap).not.toHaveProperty('correctionNote');
    expect(snap.tagIds).toEqual(['a', 'b']);
    expect(snap.hash).toMatch(/^[0-9a-f]{64}$/);
    // Identical saves still fingerprint the same (no new version).
    expect(snapshotOf(source).hash).toBe(snap.hash);
  });

  it('never selects the retired column for versions or readers', () => {
    expect(SNAPSHOT_SELECT).not.toHaveProperty('correctionNote');
    expect(DETAIL_SELECT).not.toHaveProperty('correctionNote');
  });

  it("drops an old version's note and keeps everything else", () => {
    const old = {
      ...snapshotOf(source),
      correctionNote: '3 Nov 2026: An earlier version gave the wrong quarter.',
    };
    const shown = storedSnapshot(old);
    expect(shown).not.toHaveProperty('correctionNote');
    expect(shown).toEqual(snapshotOf(source));
    // The stored JSON itself is left as it was.
    expect(old.correctionNote).toMatch(/^3 Nov 2026: /);
  });
});
