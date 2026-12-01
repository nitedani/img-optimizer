import { ImageCache, Load } from './cache.js';
import { browserEtag, browserHas, variantTag } from './etag.js';
import { Config, Format } from './types.js';

const DEFAULT_ACCEPT = 'webp';
const DEFAULT_SLOT = 'default';
const MIN_QUALITY = 1;
const MAX_QUALITY = 100;

/** One request for an image, as its lane describes it. */
export interface ImageRequest {
  /** Names the image in the cache: no public and private image share one. */
  source: string;
  load: Load;
  /** Whether a width wider than the image redirects to the image's own. */
  redirects: boolean;
  /** The browser's If-None-Match, when a 304 may answer it. */
  ifNoneMatch?: string;
  headers: Record<string, string>;
  /** Holds `size` and `quality`. */
  query: URLSearchParams;
}

/** What a request came to, for its lane to put its headers on. */
export type Outcome =
  | {
      status: 200;
      body: Buffer;
      format: Format['format'];
      etag: string;
      tag: string;
    }
  | { status: 302; width: number; quality: number }
  | { status: 304; etag: string; tag: string }
  | { status: 400 | 404 };

export type Pipeline = (request: ImageRequest) => Promise<Outcome>;

// Omitted and unlisted qualities share a slot, bounding a ?quality= sweep.
const pickEncoding = (
  { formats, qualities }: Config,
  headers: Record<string, string>,
  requestedQuality: string | null
) => {
  const accept = headers['accept'] ?? DEFAULT_ACCEPT;
  const { format, quality: defaultQuality } =
    formats.find(f => accept.includes(f.format)) || formats[0];
  const quality = requestedQuality
    ? parseInt(requestedQuality, 10)
    : defaultQuality;
  if (!(quality >= MIN_QUALITY && quality <= MAX_QUALITY)) {
    return null;
  }
  const qualityKey = qualities?.includes(quality)
    ? String(quality)
    : DEFAULT_SLOT;
  return { format, quality, qualityKey };
};

/**
 * The one path every image takes: which variant is asked for, which etag its
 * source is at, then the browser's copy, the cached variant, or a new encode
 * of the original.
 */
export const createPipeline =
  (config: Config, cache: ImageCache): Pipeline =>
  async ({ source, load, redirects, ifNoneMatch, headers, query }) => {
    const width = parseInt(query.get('size') ?? '', 10);
    const listed = config.sizes.includes(width);
    const encoding = pickEncoding(config, headers, query.get('quality'));
    // Only a redirect leads to a width outside `sizes`: the image's own.
    if (!encoding || !width || !(listed || redirects)) {
      return { status: 400 };
    }
    const { format, quality, qualityKey } = encoding;
    // Names the variant in the cache and, after its source's etag, in its ETag.
    const variant = `${format}-${width}-${qualityKey}`;

    // An etag the cache or the browser holds lets load answer without the data.
    let read = await cache.read(
      source,
      cache.etag(source, variant) ?? browserEtag(ifNoneMatch, variant),
      load
    );
    if (!read) {
      return { status: 404 };
    }
    // Looked up before the 304, which leaves the variant recently used.
    let encoded = cache.variant(source, variant, read.etag);
    const tag = variantTag(read.etag, variant);
    if (browserHas(ifNoneMatch, tag)) {
      return { status: 304, etag: read.etag, tag };
    }
    if (!encoded) {
      // The cache held this etag, but no longer its image: read it whole.
      read = read.image ? read : await cache.read(source, undefined, load);
      if (!read) {
        return { status: 404 };
      }
      const { etag, image } = read;
      if (!image) {
        throw new Error(`load returned no data for ${source}`);
      }
      encoded = cache.encode(source, variant, { etag, image }, async () => {
        if (redirects) {
          const own = await image.width();
          if (!listed && width !== own) {
            return null;
          }
          if (width > own) {
            return { redirectTo: own };
          }
        }
        return { data: await image.encode(format, width, quality) };
      });
    }
    const { etag } = read;
    const result = await encoded;
    if (!result) {
      return { status: 400 };
    }
    return 'data' in result
      ? {
          status: 200,
          body: result.data,
          format,
          etag,
          tag: variantTag(etag, variant),
        }
      : { status: 302, width: result.redirectTo, quality };
  };
