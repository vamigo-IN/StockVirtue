import sharp from 'sharp';

/**
 * A story's picture for an Instagram post: the whole picture, never
 * cropped. Instagram takes feed pictures from 4:5 (tall) to 1.91:1 (wide),
 * 320 to 1440 pixels across, so a landscape news picture (16:9, 1200×630)
 * goes at its own shape. One wider or taller than that sits whole on a
 * blurred, darkened copy of itself, at the nearest shape Instagram takes.
 */
export const INSTAGRAM_PICTURE = 'instagram.jpg';

const TALLEST = 4 / 5;
const WIDEST = 1.91;
const MIN_WIDTH = 320;
const MAX_WIDTH = 1440;

const OPEN = { limitInputPixels: 60_000_000, autoOrient: true } as const;
const JPEG = { quality: 90, mozjpeg: true } as const;
/// The backdrop is drawn this many times smaller, blurred, then enlarged:
/// a strong blur for little work, so no text shows through it.
const BACKDROP_SHRINK = 16;
const BACKDROP_BLUR = 3;

/** The size of the Instagram picture that holds a w×h picture whole. */
export function instagramBox(
  w: number,
  h: number,
): { width: number; height: number } {
  const ratio = w / h;
  // Too tall: it keeps its height and gains sides. Otherwise its width.
  const natural = ratio < TALLEST ? h * TALLEST : w;
  const width = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, natural)));
  const shape = Math.min(WIDEST, Math.max(TALLEST, ratio));
  // Rounded inside Instagram's limits, whichever way the pixel falls.
  const height = Math.min(
    Math.floor(width / TALLEST),
    Math.max(Math.ceil(width / WIDEST), Math.round(width / shape)),
  );
  return { width, height };
}

export async function instagramPicture(input: Buffer): Promise<Buffer> {
  const { autoOrient: upright } = await sharp(input, OPEN).metadata();
  const box = instagramBox(upright.width, upright.height);
  const ratio = upright.width / upright.height;
  if (ratio >= TALLEST && ratio <= WIDEST) {
    // Instagram takes its shape: only the size changes (within a pixel).
    return sharp(input, OPEN)
      .resize(box.width, box.height, { fit: 'fill' })
      .flatten({ background: '#ffffff' })
      .jpeg(JPEG)
      .toBuffer();
  }
  const [picture, small] = await Promise.all([
    sharp(input, OPEN)
      .resize(box.width, box.height, { fit: 'inside' })
      .flatten({ background: '#ffffff' })
      .png()
      .toBuffer(),
    sharp(input, OPEN)
      .resize(
        Math.ceil(box.width / BACKDROP_SHRINK),
        Math.ceil(box.height / BACKDROP_SHRINK),
        { fit: 'cover' },
      )
      .flatten({ background: '#ffffff' })
      .blur(BACKDROP_BLUR)
      .modulate({ brightness: 0.55 })
      .png()
      .toBuffer(),
  ]);
  // One resize per sharp pipeline: enlarge, then lay the picture on top.
  const backdrop = await sharp(small)
    .resize(box.width, box.height, { fit: 'fill' })
    .png()
    .toBuffer();
  return sharp(backdrop)
    .composite([{ input: picture, gravity: 'centre' }])
    .jpeg(JPEG)
    .toBuffer();
}
