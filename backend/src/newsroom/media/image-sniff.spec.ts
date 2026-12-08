import { sniffImage } from './image-sniff';
import { freeSlug, slugify } from '../slug';

describe('image sniffing', () => {
  it('recognises real image signatures', () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe(
      'jpeg',
    );
    expect(
      sniffImage(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      ),
    ).toBe('png');
    expect(sniffImage(Buffer.from('GIF89a......', 'latin1'))).toBe('gif');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe(
      'webp',
    );
    expect(sniffImage(Buffer.from('\0\0\0\x1cftypavif\0\0', 'latin1'))).toBe(
      'avif',
    );
  });

  it('rejects files that only claim to be images', () => {
    expect(
      sniffImage(Buffer.from('<html><script>alert(1)</script>')),
    ).toBeNull();
    expect(
      sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });
});

describe('slugs', () => {
  it('makes readable, safe web addresses', () => {
    expect(slugify("Sensex Jumps 900 Points! What's Next?")).toBe(
      'sensex-jumps-900-points-what-s-next',
    );
    expect(slugify('  Café & Markets ')).toBe('cafe-and-markets');
    expect(slugify('सेंसेक्स')).toBe('');
    expect(slugify('a'.repeat(200)).length).toBeLessThanOrEqual(80);
  });

  it('finds the next free slug', async () => {
    const taken = new Set(['nifty', 'nifty-2']);
    await expect(
      freeSlug('nifty', (s) => Promise.resolve(taken.has(s))),
    ).resolves.toBe('nifty-3');
    await expect(freeSlug('', () => Promise.resolve(false))).resolves.toMatch(
      /^story-\d{4}-\d{2}-\d{2}$/,
    );
  });
});
