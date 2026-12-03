import sharp from 'sharp';
import { Format, ImageBytes } from './types.js';

// EXIF orientations 5 to 8 store the image on its side.
const FIRST_SIDEWAYS_ORIENTATION = 5;

/** One source image at one etag, and the variants encoded from it. */
export class OptimizedImage {
  private readonly upright: sharp.Sharp;
  private readonly variants = new Map<string, Promise<Buffer>>();
  private readonly originalBytes: number;
  private variantBytes = 0;

  constructor(readonly etag: string, data: ImageBytes) {
    const buffer = data instanceof ArrayBuffer ? Buffer.from(data) : data;
    this.upright = sharp(buffer).rotate();
    this.originalBytes = buffer.byteLength;
  }

  /** The memory it holds: the original and every encoded variant. */
  get bytes() {
    return this.originalBytes + this.variantBytes;
  }

  /** The width it is seen at, upright. */
  async width() {
    const { width, height, orientation = 1 } = await this.upright.metadata();
    return orientation >= FIRST_SIDEWAYS_ORIENTATION ? height! : width!;
  }

  /** Encoded once and kept; never wider than the image. A failed encode is tried again next time. */
  variant(format: Format['format'], width: number, quality: number) {
    const name = `${format}-${width}-${quality}`;
    let encoded = this.variants.get(name);
    if (!encoded) {
      encoded = this.upright
        .clone()
        .resize({ width, withoutEnlargement: true })
        [format]({ quality })
        .toBuffer();
      this.variants.set(name, encoded);
      encoded.then(
        data => (this.variantBytes += data.byteLength),
        () => this.variants.delete(name)
      );
    }
    return encoded;
  }
}
