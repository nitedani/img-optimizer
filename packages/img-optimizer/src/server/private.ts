import { createInFlight, ImageCache } from './cache.js';
import { browserEtag, browserHas, variantTag } from './etag.js';
import { Image, openImage } from './image.js';
import { parseUrl, pickEncoding } from './request.js';
import { Config, ImageLoader, PrivateOptimizerResult } from './types.js';

const INTEGER = /^\d+$/;
const REVALIDATED = 'private, no-cache';
const KEPT_FOR_A_DAY = 'private, max-age=86400';
const NEVER_KEPT = 'private, no-store';
const NO_SNIFF = { 'X-Content-Type-Options': 'nosniff' };

/** What load answered for a source, its data opened as an image. */
interface Source {
  etag: string;
  /** Unset when load answered without data. */
  image?: Image;
}

const textAnswer = (status: number, body: string) => ({
  status,
  body,
  headers: {
    'Content-Type': 'text/plain',
    'Cache-Control': NEVER_KEPT,
    ...NO_SNIFF,
  },
});

/**
 * Answers a request the app has already authorized with the image `load`
 * reads at its pathname: private to the browser, revalidated by ETag.
 */
export const privateOptimizer = (config: Config, cache: ImageCache) => {
  const shareLoad = createInFlight<Source | null>();

  return async (
    url: string | URL,
    headers: Record<string, string>,
    load: ImageLoader
  ): Promise<PrivateOptimizerResult> => {
    const { pathname: src, searchParams } = parseUrl(url);
    const sizeStr = searchParams.get('size') ?? '';
    const size = Number(sizeStr);
    const qualityStr = searchParams.get('quality');
    const encoding = pickEncoding(config, headers, qualityStr);
    if (
      !INTEGER.test(sizeStr) ||
      (qualityStr && !INTEGER.test(qualityStr)) ||
      !config.sizes.includes(size) ||
      !encoding
    ) {
      return textAnswer(400, 'Bad request');
    }
    const { format, quality, qualityKey } = encoding;
    // Names the variant in the cache and, after its source's etag, in its ETag.
    const variant = `${format}-${size}-${qualityKey}`;
    const key = JSON.stringify(['private', src, variant]);
    const ifNoneMatch = headers['if-none-match'];

    const originalKey = JSON.stringify(['private', src]);
    const original = cache.original<Required<Source>>(originalKey);

    let releaseLoad = () => {};
    // A load that opened an image stays shared until the request that started it settles.
    const loadOnce = async (etag?: string) => {
      const shared = shareLoad(
        JSON.stringify([src, etag ?? null]),
        async () => {
          const loaded = await load(src, etag);
          return (
            loaded && {
              etag: loaded.etag,
              image:
                loaded.data &&
                (original?.etag === loaded.etag
                  ? original.image
                  : openImage(loaded.data)),
            }
          );
        }
      );
      releaseLoad = shared.release;
      const source = await shared.pending;
      if (!source?.image) {
        shared.release();
      }
      return source;
    };

    try {
      // An etag the cache or the browser holds lets load answer without the data.
      let source = await loadOnce(
        original?.etag ?? cache.etag(key) ?? browserEtag(ifNoneMatch, variant)
      );
      if (!source) {
        return textAnswer(404, 'Not found');
      }
      let image =
        original?.etag === source.etag ? original.image : source.image;
      if (
        !image &&
        cache.etag(key) !== source.etag &&
        !browserHas(ifNoneMatch, variantTag(source.etag, variant))
      ) {
        source = await loadOnce();
        if (!source) {
          return textAnswer(404, 'Not found');
        }
        if (!source.image) {
          throw new Error(`load returned no data for ${src}`);
        }
        image = source.image;
      }
      const { etag } = source;
      const tag = variantTag(etag, variant);
      const answerHeaders: Record<string, string> = {
        ETag: `W/${tag}`,
        'Cache-Control':
          searchParams.get('v') === etag ? KEPT_FOR_A_DAY : REVALIDATED,
        Vary: 'Accept',
      };
      if (browserHas(ifNoneMatch, tag)) {
        cache.touchVariant(key, etag);
        // Replaces a stale original, so the next revalidation passes this etag.
        if (image) {
          cache.setOriginal(originalKey, { image, etag });
        }
        return { status: 304, body: null, headers: answerHeaders };
      }
      // With no image the variant is cached still: nothing awaited since the check.
      const encoded = await cache.variant(key, etag, async () => ({
        data: await image!.encode(format, size, quality),
      }));
      // Kept in the space the variants leave, so only once this one is counted.
      if (image) {
        cache.setOriginal(originalKey, { image, etag });
      }
      return {
        status: 200,
        body: encoded.data,
        headers: {
          ...answerHeaders,
          'Content-Type': `image/${format}`,
          ...NO_SNIFF,
        },
      };
    } finally {
      releaseLoad();
    }
  };
};
