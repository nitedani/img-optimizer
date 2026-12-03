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

  delete(key: string) {
    this.images.delete(key);
  }

  /** Evicts until the rest fits; called again whenever an image grows. */
  trim() {
    let total = 0;
    for (const image of this.images.values()) {
      total += image.bytes;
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
