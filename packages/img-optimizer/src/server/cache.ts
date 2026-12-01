import { Image, openImage } from './image.js';
import { ImageLoader } from './types.js';

// A redirect still holds memory, so a zero budget keeps none.
const REDIRECT_BYTES = 64;

/** A variant's bytes, or the width a wider request is redirected to. */
export type Encoded = { data: Buffer } | { redirectTo: number };

/** Reads a source; asked with an etag that is still current, it may leave out the data. */
export type Load = (etag?: string) => ReturnType<ImageLoader>;

/** What a read found: without the image when only the etag was needed. */
interface Read {
  etag: string;
  image?: Image;
}

/** A source's image as last read, which its variants are encoded from. */
type Original = Required<Read>;

interface Variant {
  etag: string;
  /** Null for a width the image is not served at. */
  encoded: Promise<Encoded | null>;
  /** Unset while the variant is encoding. */
  bytes?: number;
}

const touch = <T>(map: Map<string, T>, key: string, value: T) => {
  map.delete(key);
  map.set(key, value);
};

/** One key of a source and its variant, or the etag a read asks with: none is mistaken for another pair's. */
const keyOf = (source: string, part: string | undefined) =>
  JSON.stringify([source, part]);

/**
 * What an optimizer holds of its images: encoded variants and the originals
 * they are encoded from, least recently used first, in one byte budget.
 * Originals only take the room variants leave, and are evicted before them.
 */
export class ImageCache {
  private bytes = 0;
  private variantBytes = 0;
  private variants = new Map<string, Variant>();
  private originals = new Map<string, Original>();
  /** Originals lent to other requests while a variant is encoded from them: not counted. */
  private lent = new Map<string, Original>();
  /** Reads under way, by source and the etag they ask with. */
  private reads = new Map<string, Promise<Read | null>>();

  constructor(private maxBytes: number) {}

  /** The etag held of a source: its original's, else this variant's. */
  etag(source: string, variant: string) {
    const held = this.held(source) ?? this.variants.get(keyOf(source, variant));
    return held?.etag;
  }

  /**
   * Reads a source once for all the requests asking with the same etag at
   * once. The image is the held original when the etag read is its own, else
   * the data opened; none when `etag` is still current and no original is held.
   */
  async read(source: string, etag: string | undefined, load: Load) {
    // An original being encoded from is as fresh as the request that read it.
    const lent = this.lent.get(source);
    if (lent && lent.etag === etag) {
      return lent;
    }
    const key = keyOf(source, etag);
    let reading = this.reads.get(key);
    if (!reading) {
      reading = this.readOnce(source, etag, load).finally(() =>
        this.reads.delete(key)
      );
      this.reads.set(key, reading);
    }
    return reading;
  }

  /** The cached variant at `etag`, encoded or still encoding; asking keeps it recently used. */
  variant(source: string, variant: string, etag: string) {
    const key = keyOf(source, variant);
    const cached = this.variants.get(key);
    if (cached?.etag === etag) {
      touch(this.variants, key, cached);
      return cached.encoded;
    }
  }

  /**
   * Encodes a variant once for all the requests asking at once, then keeps
   * what fits: the variant first, its original in the room variants leave.
   * A failed encode keeps neither.
   */
  encode(
    source: string,
    variant: string,
    original: Original,
    encode: () => Promise<Encoded | null>
  ) {
    const cached = this.variant(source, variant, original.etag);
    if (cached) {
      return cached;
    }
    const key = keyOf(source, variant);
    this.deleteVariant(key);
    const entry: Variant = { etag: original.etag, encoded: encode() };
    this.variants.set(key, entry);
    const lends = !this.lent.has(source);
    if (lends) {
      this.lent.set(source, original);
    }
    const settle = (result: Encoded | null) => {
      if (lends) {
        this.lent.delete(source);
      }
      this.keepVariant(key, entry, result);
    };
    entry.encoded.then(
      result => {
        settle(result);
        this.keepOriginal(source, original);
      },
      () => settle(null)
    );
    return entry.encoded;
  }

  private held(source: string) {
    return this.lent.get(source) ?? this.originals.get(source);
  }

  private async readOnce(
    source: string,
    etag: string | undefined,
    load: Load
  ): Promise<Read | null> {
    const loaded = await load(etag);
    if (!loaded) {
      return null;
    }
    const held = this.held(source);
    if (held?.etag === loaded.etag) {
      return held;
    }
    // A cached original of another etag is stale.
    this.deleteOriginal(source);
    return {
      etag: loaded.etag,
      image: loaded.data && openImage(loaded.data),
    };
  }

  private keepVariant(key: string, variant: Variant, result: Encoded | null) {
    // A variant replaced while it encoded changes nothing.
    if (this.variants.get(key) !== variant) {
      return;
    }
    const bytes =
      result && ('data' in result ? result.data.length : REDIRECT_BYTES);
    if (!bytes || bytes > this.maxBytes) {
      this.variants.delete(key);
      return;
    }
    variant.bytes = bytes;
    this.bytes += bytes;
    this.variantBytes += bytes;
    touch(this.variants, key, variant);
    this.trim();
  }

  private keepOriginal(source: string, original: Original) {
    this.deleteOriginal(source);
    if (this.variantBytes + original.image.bytes > this.maxBytes) {
      return;
    }
    this.originals.set(source, original);
    this.bytes += original.image.bytes;
    this.trim();
  }

  private deleteVariant(key: string) {
    const bytes = this.variants.get(key)?.bytes ?? 0;
    this.bytes -= bytes;
    this.variantBytes -= bytes;
    this.variants.delete(key);
  }

  private deleteOriginal(source: string) {
    this.bytes -= this.originals.get(source)?.image.bytes ?? 0;
    this.originals.delete(source);
  }

  private trim() {
    for (const source of this.originals.keys()) {
      if (this.bytes <= this.maxBytes) {
        return;
      }
      this.deleteOriginal(source);
    }
    for (const [key, variant] of this.variants) {
      if (this.bytes <= this.maxBytes) {
        return;
      }
      if (variant.bytes !== undefined) {
        this.deleteVariant(key);
      }
    }
  }
}
