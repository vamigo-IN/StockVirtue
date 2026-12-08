import sharp from 'sharp';
import { MAX_EDGE, optimizeImage, stripWebpMetadata } from './image-optimizer';
import { sniffImage } from './image-sniff';

/** A photo-like picture: soft noise over a gradient. */
async function photo(width: number, height: number) {
  const noise = await sharp({
    create: {
      width,
      height,
      channels: 3,
      noise: { type: 'gaussian', mean: 128, sigma: 30 },
    },
  })
    .blur(2)
    .png()
    .toBuffer();
  return sharp({
    create: { width, height, channels: 3, background: '#2b6cb0' },
  })
    .composite([{ input: noise, blend: 'soft-light' }])
    .jpeg({ quality: 92 })
    .toBuffer();
}

describe('image optimizer', () => {
  jest.setTimeout(60_000);

  it('turns a JPEG into WebP, scaled to the longest side, with copies', async () => {
    const jpg = await photo(3000, 2000);
    const out = await optimizeImage(jpg, 'jpeg');
    expect(sniffImage(out.data)).toBe('webp');
    expect(out.method).toBe('converted');
    expect([out.width, out.height]).toEqual([MAX_EDGE, 1600]);
    expect(out.variants.map((v) => v.width)).toEqual([480, 1200]);
    for (const v of out.variants) expect(sniffImage(v.data)).toBe('webp');
    expect(out.data.length).toBeLessThan(jpg.length);
  });

  it('keeps transparency and stays lossless for flat graphics', async () => {
    const png = await sharp({
      create: {
        width: 600,
        height: 300,
        channels: 4,
        background: { r: 22, g: 163, b: 74, alpha: 0 },
      },
    })
      .composite([
        {
          input: Buffer.from(
            '<svg width="600" height="300"><rect x="50" y="50" width="200" height="200" fill="#16a34a"/></svg>',
          ),
        },
      ])
      .png()
      .toBuffer();
    const out = await optimizeImage(png, 'png');
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.hasAlpha).toBe(true);
    expect(out.lossless).toBe(true);
    expect(out.variants.map((v) => v.width)).toEqual([480]);
  });

  it('keeps an uploaded WebP as sent, minus its EXIF', async () => {
    const webp = await sharp(await photo(800, 600))
      .webp({ quality: 80 })
      .withExif({
        IFD0: { Artist: 'Camera owner', Make: 'PhoneCo' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '18/1 31/1 0/1' },
      })
      .toBuffer();
    expect((await sharp(webp).metadata()).exif).toBeDefined();
    const out = await optimizeImage(webp, 'webp');
    expect(out.method).toBe('kept');
    expect((await sharp(out.data).metadata()).exif).toBeUndefined();
    const [a, b] = await Promise.all([
      sharp(webp).raw().toBuffer(),
      sharp(out.data).raw().toBuffer(),
    ]);
    expect(b.equals(a)).toBe(true);
  });

  it('stores a sideways phone photo upright', async () => {
    const side = await sharp(await photo(600, 400))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const out = await optimizeImage(side, 'jpeg');
    expect([out.width, out.height]).toEqual([400, 600]);
  });

  it('keeps an animation animated', async () => {
    const frames = await Promise.all(
      ['#16a34a', '#2563eb'].map((background) =>
        sharp({ create: { width: 64, height: 48, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    const gif = await sharp(frames, { join: { animated: true } })
      .gif({ delay: [100, 100], loop: 0 })
      .toBuffer();
    const out = await optimizeImage(gif, 'gif');
    const meta = await sharp(out.data, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(2);
    expect([out.width, out.height]).toEqual([64, 48]);
    expect(out.variants).toEqual([]);
  });

  it('refuses a damaged file', async () => {
    const jpg = await photo(400, 300);
    await expect(
      optimizeImage(jpg.subarray(0, 600), 'jpeg'),
    ).rejects.toBeDefined();
  });

  it('drops anything after the end of a WebP', async () => {
    const webp = await sharp(await photo(200, 100))
      .webp()
      .toBuffer();
    const tail = Buffer.from('<script>alert(1)</script>');
    const out = stripWebpMetadata(Buffer.concat([webp, tail]));
    expect(out).not.toBeNull();
    expect(out!.includes(tail)).toBe(false);
    expect(stripWebpMetadata(Buffer.from('RIFF....WEBPjunk'))).toBeNull();
  });
});
