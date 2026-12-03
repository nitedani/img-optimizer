import { OptimizedImage } from './image.js';

/** Images by key within a byte budget, evicting the least recently used. */
export class ImageCache {
  private readonly images = new Map<string, OptimizedImage>();

  constructor(private readonly maxBytes: number) {}

  get(key: string) {
    const image = this.images.get(key);
    if (image) {
      this.images.delete(key);
      this.images.set(key, image);
    }
    return image;
  }

  set(key: string, image: OptimizedImage) {
    this.images.delete(key);
    this.images.set(key, image);
    this.trim();
  }

  /** Forgets `key`, or only `image` if given and still cached under it. */
  delete(key: string, image?: OptimizedImage) {
    if (!image || this.images.get(key) === image) {
      this.images.delete(key);
    }
  }

  /** Evicts until the rest fits; called again whenever an image grows. */
  trim() {
    let total = 0;
    for (const [key, image] of this.images) {
      // An image larger than the whole budget goes alone, sparing the others.
      if (image.bytes > this.maxBytes) {
        this.images.delete(key);
      } else {
        total += image.bytes;
      }
    }
    // A Map iterates in insertion order: least recently used first.
    for (const [key, image] of this.images) {
      if (total <= this.maxBytes) {
        return;
      }
      total -= image.bytes;
      this.images.delete(key);
    }
  }
}
