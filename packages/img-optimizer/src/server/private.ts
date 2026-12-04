import { ImageCache } from './cache.js';
import {
  assertValidEtag,
  hasRewrittenPath,
  matchesIfNoneMatch,
  negotiateFormatAndQuality,
  normalizeHeaders,
  parsePositiveInteger,
  parseRequestUrl,
} from './http.js';
import {
  Format,
  ImageLoader,
  OptimizerInput,
  OptimizerResult,
} from './types.js';

const VERSIONED_CACHE_CONTROL = 'private, max-age=86400';
const REVALIDATED_CACHE_CONTROL = 'private, no-cache';
const PRIVATE_TEXT_HEADERS = {
  'Content-Type': 'text/plain',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};

export interface PrivateOptimizerConfig {
  cache: ImageCache;
  sizes: readonly number[];
  qualities: readonly number[];
  formats: readonly Format[];
}

const privateText = (status: number, body: string): OptimizerResult => ({
  status,
  body,
  headers: { ...PRIVATE_TEXT_HEADERS },
});

/** Serves a route-guarded image identified by its URL pathname, revalidated via `load` and HTTP ETag. */
export const optimizePrivateImage = async (
  config: PrivateOptimizerConfig,
  input: OptimizerInput,
  load: ImageLoader
): Promise<OptimizerResult> => {
  const url = parseRequestUrl(input.url);
  if (!url) {
    return privateText(400, 'Bad request');
  }

  const width = parsePositiveInteger(url.searchParams.get('size'));
  const src = url.pathname;
  if (
    !width ||
    !config.sizes.includes(width) ||
    !src ||
    hasRewrittenPath(input.url, src)
  ) {
    return privateText(400, 'Bad request');
  }

  const headers = normalizeHeaders(input.headers);
  const { format, quality } = negotiateFormatAndQuality(
    headers['accept'],
    url.searchParams.get('quality'),
    config.formats,
    config.qualities
  );

  try {
    const cacheKey = `private:${src}`;
    const image = await config.cache.revalidate(cacheKey, async cachedEtag => {
      const loaded = await load(src, cachedEtag);
      if (loaded && loaded.etag !== cachedEtag) {
        assertValidEtag(loaded.etag, src);
      }
      return loaded;
    });
    if (!image) {
      return privateText(404, 'Not found');
    }

    const quotedTag = `"${image.etag}-${format}-${width}-${quality}"`;
    const isVersioned = url.searchParams.get('v') === image.etag;
    const validationHeaders: Record<string, string> = {
      ETag: `W/${quotedTag}`,
      'Cache-Control': isVersioned
        ? VERSIONED_CACHE_CONTROL
        : REVALIDATED_CACHE_CONTROL,
      Vary: 'Accept',
    };

    if (matchesIfNoneMatch(headers['if-none-match'], quotedTag)) {
      return { status: 304, body: null, headers: validationHeaders };
    }

    const body = await config.cache.encode(
      cacheKey,
      image,
      format,
      width,
      quality
    );
    return {
      status: 200,
      body,
      headers: {
        'Content-Type': `image/${format}`,
        ...validationHeaders,
        'X-Content-Type-Options': 'nosniff',
      },
    };
  } catch (error) {
    console.error(error);
    return privateText(500, 'Internal server error');
  }
};
