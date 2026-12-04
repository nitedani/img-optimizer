import sharp from 'sharp';
import { Format, ImageBytes } from './types.js';

// EXIF orientations 5–8 rotate the image by 90° or 270°, swapping width and height.
const EXIF_TRANSPOSED_ORIENTATION = 5;

/** One validated source image at one etag, and the resized variants encoded from it. */
export class OptimizedImage {
  private totalBytes: number;
  private readonly variants = new Map<string, Promise<Buffer>>();

  private constructor(
    readonly etag: string,
    private readonly upright: sharp.Sharp,
    /** Upright width in pixels after EXIF orientation is applied. */
    readonly width: number,
    initialBytes: number
  ) {
    this.totalBytes = initialBytes;
  }

  /** Decodes metadata once to validate the bytes and determine the upright width. */
  static async open(data: ImageBytes, etag = ''): Promise<OptimizedImage> {
    const buffer = data instanceof ArrayBuffer ? Buffer.from(data) : data;
    const upright = sharp(buffer).rotate();
    const { width, height, orientation = 1 } = await upright.metadata();
    const uprightWidth =
      orientation >= EXIF_TRANSPOSED_ORIENTATION ? height : width;
    if (!uprightWidth) {
      throw new Error('Image dimensions are missing');
    }
    return new OptimizedImage(etag, upright, uprightWidth, buffer.byteLength);
  }

  /** Total memory held by this image: the source bytes plus every encoded variant. */
  get bytes(): number {
    return this.totalBytes;
  }

  /** Encodes and caches one variant without upscaling; failed encodes are not cached. */
  encode(
    format: Format['format'],
    width: number,
    quality: number
  ): Promise<Buffer> {
    const key = `${format}-${width}-${quality}`;
    const cached = this.variants.get(key);
    if (cached) {
      return cached;
    }

    const pending = this.renderVariant(format, width, quality).then(
      buffer => {
        this.totalBytes += buffer.byteLength;
        return buffer;
      },
      error => {
        this.variants.delete(key);
        throw error;
      }
    );
    this.variants.set(key, pending);
    return pending;
  }

  private renderVariant(
    format: Format['format'],
    width: number,
    quality: number
  ): Promise<Buffer> {
    return this.upright
      .clone()
      .resize({ width, withoutEnlargement: true })
      [format]({ quality })
      .toBuffer();
  }
}
