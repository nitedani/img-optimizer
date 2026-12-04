import { OptimizedImage } from './image.js';
import { Format, ImageBytes, LoadedImage } from './types.js';

export type RevalidateLoader = (
  etag?: string
) => LoadedImage | null | Promise<LoadedImage | null>;

/** LRU cache of decoded source images and their variants, bounded by total memory. */
export class ImageCache {
  private readonly entries = new Map<string, OptimizedImage>();
  private readonly inFlightLoads = new Map<string, Promise<OptimizedImage>>();
  private readonly inFlightRevalidations = new Map<
    string,
    Promise<OptimizedImage | null>
  >();

  constructor(private readonly maxBytes: number) {}

  /** Returns a cached immutable image, or coalesces concurrent reads for the same key. */
  getOrLoad(
    key: string,
    readBytes: () => ImageBytes | Promise<ImageBytes>
  ): Promise<OptimizedImage> {
    const cached = this.touch(key);
    if (cached) {
      return Promise.resolve(cached);
    }

    return this.coalesce(this.inFlightLoads, key, async () => {
      const image = await OptimizedImage.open(await readBytes());
      this.store(key, image);
      return image;
    });
  }

  /** Coalesces concurrent revalidations for a mutable image identified by its etag. */
  revalidate(
    key: string,
    read: RevalidateLoader
  ): Promise<OptimizedImage | null> {
    return this.coalesce(this.inFlightRevalidations, key, async () => {
      const cached = this.touch(key);
      const loaded = await read(cached?.etag);
      if (!loaded) {
        this.entries.delete(key);
        return null;
      }
      if (cached && loaded.etag === cached.etag) {
        return cached;
      }
      if (!loaded.data) {
        throw new Error(`load returned no data for ${key}`);
      }
      const image = await OptimizedImage.open(loaded.data, loaded.etag);
      this.store(key, image);
      return image;
    });
  }

  /** Encodes one variant, enforcing the byte budget and evicting images that fail to decode. */
  async encode(
    key: string,
    image: OptimizedImage,
    format: Format['format'],
    width: number,
    quality: number
  ): Promise<Buffer> {
    try {
      const buffer = await image.encode(format, width, quality);
      this.trim();
      return buffer;
    } catch (error) {
      this.deleteIfSame(key, image);
      throw error;
    }
  }

  private coalesce<T>(
    pending: Map<string, Promise<T>>,
    key: string,
    run: () => Promise<T>
  ): Promise<T> {
    const existing = pending.get(key);
    if (existing) {
      return existing;
    }
    const promise = run().finally(() => {
      pending.delete(key);
    });
    pending.set(key, promise);
    return promise;
  }

  private touch(key: string): OptimizedImage | undefined {
    const image = this.entries.get(key);
    if (image) {
      this.entries.delete(key);
      this.entries.set(key, image);
    }
    return image;
  }

  private store(key: string, image: OptimizedImage): void {
    this.entries.delete(key);
    this.entries.set(key, image);
    this.trim();
  }

  private deleteIfSame(key: string, image: OptimizedImage): void {
    if (this.entries.get(key) === image) {
      this.entries.delete(key);
    }
  }

  private trim(): void {
    let totalBytes = 0;
    for (const [key, image] of this.entries) {
      // Drop oversized images alone so they do not evict the rest of the cache.
      if (image.bytes > this.maxBytes) {
        this.entries.delete(key);
      } else {
        totalBytes += image.bytes;
      }
    }

    // Map preserves insertion order, so the least recently used entries are evicted first.
    for (const [key, image] of this.entries) {
      if (totalBytes <= this.maxBytes) {
        return;
      }
      totalBytes -= image.bytes;
      this.entries.delete(key);
    }
  }
}
