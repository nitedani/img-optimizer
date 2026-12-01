import { createCache, Load } from './cache.js';
import {
  browserEtag,
  parseEntityTags,
  parseHeaders,
  parseUrl,
  pickFormat,
  redirectLocation,
  variantTag,
} from './http.js';
import {
  OptimizerInput,
  OptimizerOptions,
  PrivateOptimizerResult,
} from './types.js';

const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_SLOT = 'default';
const MIN_QUALITY = 1;
const MAX_QUALITY = 100;
const KEPT_FOR_A_YEAR = 'public, max-age=31536000, immutable';
const KEPT_FOR_A_DAY = 'private, max-age=86400';
const REVALIDATED = 'private, no-cache';
const NO_SNIFF = { 'X-Content-Type-Options': 'nosniff' };
const PRIVATE_TEXT_HEADERS = {
  'Content-Type': 'text/plain',
  'Cache-Control': 'private, no-store',
  ...NO_SNIFF,
};

type Config = Required<
  Pick<OptimizerOptions, 'sizes' | 'cacheSizeMb' | 'formats'>
> &
  Pick<OptimizerOptions, 'qualities'>;
type Input = Pick<OptimizerInput, 'url' | 'headers'>;
type Source = { name: string; load: Load };
type ResolveSource<I> = (
  url: URL,
  headers: Record<string, string>,
  input: I
) => Source | string;

const privateHeaders = (url: URL, etag: string, variant: string) => ({
  ETag: `W/${variantTag(etag, variant)}`,
  'Cache-Control':
    url.searchParams.get('v') === etag ? KEPT_FOR_A_DAY : REVALIDATED,
  Vary: 'Accept',
});

/** The variant a width, Accept header and `?quality=` ask for; null outside 1 to 100. */
const pickVariant = (
  { formats, qualities, sizes }: Config,
  width: number,
  accept: string | undefined,
  askedQuality: string | null
) => {
  const { format, quality: defaultQuality } = pickFormat(formats, accept);
  const quality = askedQuality ? parseInt(askedQuality, 10) : defaultQuality;
  if (!(quality >= MIN_QUALITY && quality <= MAX_QUALITY)) {
    return null;
  }
  // Omitted and unlisted qualities share a slot, bounding a ?quality= sweep.
  const slot = qualities?.includes(quality) ? quality : DEFAULT_SLOT;
  return {
    format,
    quality,
    listed: sizes.includes(width),
    // Names the variant in the cache and, after its source's etag, in its ETag.
    variant: `${format}-${width}-${slot}`,
  };
};

/** The one path every image takes: validate, check source etag, serve 304/cached variant/encode. */
export const createPipeline = <I extends Input>(
  config: Config,
  mode: 'public' | 'private',
  resolveSource: ResolveSource<I>
) => {
  const isPrivate = mode === 'private';
  const cache = createCache(config.cacheSizeMb * BYTES_PER_MB);
  const text = (status: number, body: string) => ({
    status,
    body,
    headers: isPrivate ? PRIVATE_TEXT_HEADERS : {},
  });

  return async (input: I): Promise<PrivateOptimizerResult> => {
    const url = parseUrl(input.url);
    const headers = parseHeaders(input.headers);
    // 0.0.4 refuses a request without a width first, then its source, then its quality.
    const width = parseInt(url.searchParams.get('size') ?? '', 10);
    if (!width) {
      return text(400, 'Bad request');
    }
    const source = resolveSource(url, headers, input);
    if (typeof source === 'string') {
      return text(400, source);
    }
    const picked = pickVariant(
      config,
      width,
      headers['accept'],
      url.searchParams.get('quality')
    );
    // Only a redirect leads to a width outside `sizes`: the image's own.
    if (!picked || (!picked.listed && isPrivate)) {
      return text(400, 'Bad request');
    }
    const { variant, format, quality, listed } = picked;
    const { name, load } = source;
    const tags = isPrivate ? parseEntityTags(headers['if-none-match']) : [];
    try {
      // An etag the cache or the browser holds lets load answer without the data.
      let read = await cache.read(
        name,
        cache.etag(name, variant) ?? browserEtag(tags, variant),
        load
      );
      if (!read) {
        return text(404, 'Not found');
      }
      // Looked up before the 304, which leaves the variant recently used.
      let encoded = cache.variant(name, variant, read.etag);
      if (tags.includes('*') || tags.includes(variantTag(read.etag, variant))) {
        return {
          status: 304,
          body: null,
          headers: privateHeaders(url, read.etag, variant),
        };
      }
      if (!encoded) {
        // The cache held this etag, but no longer its image: read it whole.
        read = read.image ? read : await cache.read(name, undefined, load);
        if (!read) {
          return text(404, 'Not found');
        }
        const { etag, image } = read;
        if (!image) {
          throw new Error(`load returned no data for ${name}`);
        }
        encoded = cache.encode(name, variant, { etag, image }, async () => {
          if (!isPrivate) {
            const own = await image.width();
            if (!listed && width !== own) {
              return null;
            }
            if (width > own) {
              return own;
            }
          }
          return image.encode(format, width, quality);
        });
      }
      const result = await encoded;
      if (result === null) {
        return text(400, 'Bad request');
      }
      if (typeof result === 'number') {
        return {
          status: 302,
          body: '',
          headers: { Location: redirectLocation(url, result, quality) },
        };
      }
      const responseHeaders = isPrivate
        ? {
            ...privateHeaders(url, read.etag, variant),
            'Content-Type': `image/${format}`,
            ...NO_SNIFF,
          }
        : {
            'Content-Type': `image/${format}`,
            'Cache-Control': KEPT_FOR_A_YEAR,
          };
      return { status: 200, body: result, headers: responseHeaders };
    } catch (error) {
      if (isPrivate) {
        throw error;
      }
      console.error(error);
      return text(400, 'Bad request');
    }
  };
};
