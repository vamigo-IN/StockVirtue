import { Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import sharp from 'sharp';
import { sniffImage } from '../newsroom/media/image-sniff';

/** The largest logo file taken in. The portal shrinks it before sending. */
export const LOGO_MAX_BYTES = 5 * 1024 * 1024;
/** Its longest side as stored: sharp on a printed certificate. */
export const LOGO_MAX_EDGE = 800;
/** Smaller than this, it would look blurred everywhere. */
const LOGO_MIN_EDGE = 64;
const LOGO_MAX_PIXELS = 40_000_000;
/** Longer than this one way, it's a banner rather than a logo. */
const LOGO_MAX_RATIO = 6;

export interface LogoImage {
  data: Buffer;
  width: number;
  height: number;
}

/** A request's body as bytes, up to LOGO_MAX_BYTES. */
export async function readLogo(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const tooLarge = () =>
    new PayloadTooLargeException(
      `A logo can be up to ${LOGO_MAX_BYTES / 1024 / 1024} MB.`,
    );
  await pipeline(
    body,
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > LOGO_MAX_BYTES) return done(tooLarge());
        chunks.push(chunk);
        done();
      },
    }),
  );
  if (bytes === 0) {
    throw new BadRequestException('That file is empty. Choose it again.');
  }
  return Buffer.concat(chunks, bytes);
}

/**
 * An organizer's logo, checked by its bytes (not its name) and turned into
 * one WebP with its transparency: no metadata, no animation, at most
 * LOGO_MAX_EDGE on a side.
 */
export async function makeLogo(original: Buffer): Promise<LogoImage> {
  if (!sniffImage(original)) {
    throw new BadRequestException(
      'Upload a JPEG, PNG or WebP picture of your logo.',
    );
  }
  let made: { data: Buffer; info: sharp.OutputInfo };
  try {
    made = await sharp(original, {
      limitInputPixels: LOGO_MAX_PIXELS,
      failOn: 'error',
    })
      .rotate()
      .resize({
        width: LOGO_MAX_EDGE,
        height: LOGO_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 90, alphaQuality: 100, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new BadRequestException(
      "That picture couldn't be read. It may be damaged or too large.",
    );
  }
  const { width, height } = made.info;
  const [long, short] = width > height ? [width, height] : [height, width];
  // First the shape: a long, thin one also comes out small.
  if (long > short * LOGO_MAX_RATIO) {
    throw new BadRequestException(
      'That picture is too long and thin for a logo. Crop it closer.',
    );
  }
  if (short < LOGO_MIN_EDGE) {
    throw new BadRequestException(
      `That picture is too small (${width}×${height}). Use one at least ${LOGO_MIN_EDGE} pixels on each side.`,
    );
  }
  return { data: made.data, width, height };
}
