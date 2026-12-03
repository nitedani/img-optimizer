import sharp from 'sharp';
import { Format, ImageBytes } from './types.js';

/** One source image at one etag, and the variants encoded from it. */
export class OptimizedImage {
  /** The memory it holds: the original and every encoded variant. */
  bytes: number;
  private readonly upright: sharp.Sharp;
  private readonly variants = new Map<string, Promise<Buffer>>();
  private uprightWidth?: Promise<number>;

  constructor(readonly etag: string, data: ImageBytes) {
    const buffer = data instanceof ArrayBuffer ? Buffer.from(data) : data;
    this.upright = sharp(buffer).rotate();
    this.bytes = buffer.byteLength;
  }

  /** The width it is seen at, upright. */
  width() {
    return (this.uprightWidth ??= this.upright
      .metadata()
      // EXIF orientations 5 to 8 store the image on its side.
      .then(({ width, height, orientation = 1 }) =>
        orientation >= 5 ? height! : width!
      ));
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
        data => (this.bytes += data.byteLength),
        () => this.variants.delete(name)
      );
    }
    return encoded;
  }
}
