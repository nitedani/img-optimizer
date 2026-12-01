import { Image, openImage } from './image.js';
import { ImageLoader } from './types.js';

// A redirect still holds memory, so a zero budget keeps none.
const REDIRECT_BYTES = 64;

/** A variant's bytes, or the width a wider request is redirected to. */
export type Encoded = Buffer | number;

/** Reads a source; asked with an etag that is still current, it may leave out the data. */
export type Load = (etag?: string) => ReturnType<ImageLoader>;

interface Read {
  etag: string;
  image?: Image;
}
type Original = Required<Read>;

interface Variant {
  etag: string;
  /** Null for a width the image is not served at. */
  encoded: Promise<Encoded | null>;
  /** Unset while the variant is encoding. */
  bytes?: number;
}

const keyOf = (source: string, part: string | undefined) =>
  JSON.stringify([source, part]);

/** Variants and originals in one byte budget: originals take only leftover room and are evicted first. */
export const createCache = (maxBytes: number) => {
  let variantBytes = 0;
  let originalBytes = 0;
  const variants = new Map<string, Variant>();
  const originals = new Map<string, Original>();
  // Originals lent to other requests while a variant is encoded from them: not counted.
  const lent = new Map<string, Original>();
  const reads = new Map<string, Promise<Read | null>>();

  const held = (source: string) => lent.get(source) ?? originals.get(source);

  const dropVariant = (key: string) => {
    variantBytes -= variants.get(key)?.bytes ?? 0;
    variants.delete(key);
  };

  const dropOriginal = (source: string) => {
    originalBytes -= originals.get(source)?.image.bytes ?? 0;
    originals.delete(source);
  };

  const trim = () => {
    for (const source of originals.keys()) {
      if (variantBytes + originalBytes <= maxBytes) {
        return;
      }
      dropOriginal(source);
    }
    for (const [key, entry] of variants) {
      if (variantBytes <= maxBytes) {
        return;
      }
      if (entry.bytes !== undefined) {
        dropVariant(key);
      }
    }
  };

  const keepVariant = (key: string, entry: Variant, result: Encoded | null) => {
    // A variant replaced while it encoded changes nothing.
    if (variants.get(key) !== entry) {
      return;
    }
    variants.delete(key);
    const bytes =
      result && (typeof result === 'number' ? REDIRECT_BYTES : result.length);
    if (!bytes || bytes > maxBytes) {
      return;
    }
    entry.bytes = bytes;
    variantBytes += bytes;
    variants.set(key, entry);
    trim();
  };

  const keepOriginal = (source: string, original: Original) => {
    dropOriginal(source);
    if (variantBytes + original.image.bytes > maxBytes) {
      return;
    }
    originals.set(source, original);
    originalBytes += original.image.bytes;
    trim();
  };

  /** The etag held of a source: its original's, else this variant's. */
  const etag = (source: string, name: string) =>
    (held(source) ?? variants.get(keyOf(source, name)))?.etag;

  /** The cached variant at `etag`, encoded or still encoding; asking keeps it recently used. */
  const variant = (source: string, name: string, version: string) => {
    const key = keyOf(source, name);
    const cached = variants.get(key);
    if (cached?.etag === version) {
      variants.delete(key);
      variants.set(key, cached);
      return cached.encoded;
    }
  };

  /** Reads a source once for concurrent requests with the same etag; omits the image when still current. */
  const read = (source: string, version: string | undefined, load: Load) => {
    // An original being encoded from is as fresh as the request that read it.
    const active = lent.get(source);
    if (active && active.etag === version) {
      return Promise.resolve(active);
    }
    const key = keyOf(source, version);
    const pending = reads.get(key);
    if (pending) {
      return pending;
    }
    const reading = (async () => {
      const loaded = await load(version);
      if (!loaded) {
        return null;
      }
      const existing = held(source);
      if (existing?.etag === loaded.etag) {
        return existing;
      }
      // A cached original of another etag is stale.
      dropOriginal(source);
      return {
        etag: loaded.etag,
        image: loaded.data && openImage(loaded.data),
      };
    })().finally(() => reads.delete(key));
    reads.set(key, reading);
    return reading;
  };

  /** Encodes a variant once for concurrent callers, then keeps the variant first and its original if room remains. */
  const encode = (
    source: string,
    name: string,
    original: Original,
    run: () => Promise<Encoded | null>
  ) => {
    const cached = variant(source, name, original.etag);
    if (cached) {
      return cached;
    }
    const key = keyOf(source, name);
    dropVariant(key);
    const entry: Variant = { etag: original.etag, encoded: run() };
    variants.set(key, entry);
    const lends = !lent.has(source);
    if (lends) {
      lent.set(source, original);
    }
    const settle = (result: Encoded | null) => {
      if (lends) {
        lent.delete(source);
      }
      keepVariant(key, entry, result);
    };
    entry.encoded.then(
      result => {
        settle(result);
        keepOriginal(source, original);
      },
      () => settle(null)
    );
    return entry.encoded;
  };

  return { etag, variant, read, encode };
};
