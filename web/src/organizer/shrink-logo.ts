/** The longest side sent; the API keeps logos at this size (organizer-logo.ts). */
const MAX_EDGE = 800;

/**
 * A logo file made ready to send: drawn in the browser at 800 px at most,
 * as a WebP (a PNG where the browser can't make one), with its
 * transparency. A camera-sized picture then uploads in a second and never
 * meets the server's size limit, and an SVG becomes a picture.
 */
export async function shrinkLogo(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await load(url);
    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    if (!longest) throw new Error('no size');
    const vector = file.type === 'image/svg+xml';
    const scale = vector ? MAX_EDGE / longest : Math.min(1, MAX_EDGE / longest);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) =>
      canvas.toBlob(done, 'image/webp', 0.95),
    );
    if (!blob) throw new Error('no picture');
    return blob;
  } catch {
    throw new Error(
      "That file couldn't be opened as a picture. Use a PNG, JPEG, WebP or SVG.",
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((done, failed) => {
    const img = new Image();
    img.onload = () => done(img);
    img.onerror = () => failed(new Error('not a picture'));
    img.src = url;
  });
}
