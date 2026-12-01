import { ImageCache, Load } from './cache.js';
import {
  browserEtag,
  browserHas,
  parseHeaders,
  parseUrl,
  pickFormat,
  variantTag,
} from './http.js';
import {
  Format,
  OptimizerInput,
  OptimizerOptions,
  PrivateOptimizerResult,
} from './types.js';

const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_SLOT = 'default';
const MIN_QUALITY = 1;
const MAX_QUALITY = 100;

/** The options every optimizer takes, with their defaults filled in. */
export type Config = Required<
  Pick<OptimizerOptions, 'sizes' | 'cacheSizeMb' | 'formats'>
> &
  Pick<OptimizerOptions, 'qualities'>;

/** What every request passes in; an optimizer's own input adds to it. */
type Input = Pick<OptimizerInput, 'url' | 'headers'>;

/** The image a request names: its name in the cache, and how it is read. */
export interface Source {
  name: string;
  load: Load;
}

/** What a request came to: its status and body, and what its headers are made of. */
export type Outcome =
  | {
      status: 200;
      body: Buffer;
      format: Format['format'];
      etag: string;
      tag: string;
    }
  | { status: 302; body: ''; width: number; quality: number }
  | { status: 304; body: null; etag: string; tag: string }
  | { status: 400 | 404; body: string };

/** What a public and a private optimizer answer differently in. */
export interface Policy<I> {
  /** The image a request names, or the body of the 400 that refuses it. */
  source(url: URL, headers: Record<string, string>, input: I): Source | string;
  /** Whether a request wider than the image redirects to the image's width, or is answered at it. */
  redirects: boolean;
  /** Whether a 304 answers a browser that holds the variant. */
  revalidates: boolean;
  /** Whether a failed read or encode rejects, or is logged and answered 400. */
  rejects: boolean;
  headers(outcome: Outcome, url: URL): Record<string, string>;
}

type Variant = NonNullable<ReturnType<typeof pickVariant>>;

const BAD_REQUEST: Outcome = { status: 400, body: 'Bad request' };
const NOT_FOUND: Outcome = { status: 404, body: 'Not found' };

/** The variant a width, the Accept header and `?quality=` ask for; none for a quality outside 1 to 100. */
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
    width,
    quality,
    listed: sizes.includes(width),
    // Names the variant in the cache and, after its source's etag, in its ETag.
    name: `${format}-${width}-${slot}`,
  };
};

/**
 * The one path every image takes: which variant is asked for, which etag its
 * source is at, then the browser's copy, the cached variant, or a new encode
 * of the original.
 */
export const createPipeline = <I extends Input>(
  config: Config,
  policy: Policy<I>
) => {
  const cache = new ImageCache(config.cacheSizeMb * BYTES_PER_MB);

  const serve = async (
    { name, load }: Source,
    { name: variant, format, width, quality, listed }: Variant,
    ifNoneMatch: string | undefined
  ): Promise<Outcome> => {
    // An etag the cache or the browser holds lets load answer without the data.
    let read = await cache.read(
      name,
      cache.etag(name, variant) ?? browserEtag(ifNoneMatch, variant),
      load
    );
    if (!read) {
      return NOT_FOUND;
    }
    // Looked up before the 304, which leaves the variant recently used.
    let encoded = cache.variant(name, variant, read.etag);
    const tag = variantTag(read.etag, variant);
    if (browserHas(ifNoneMatch, tag)) {
      return { status: 304, body: null, etag: read.etag, tag };
    }
    if (!encoded) {
      // The cache held this etag, but no longer its image: read it whole.
      read = read.image ? read : await cache.read(name, undefined, load);
      if (!read) {
        return NOT_FOUND;
      }
      const { etag, image } = read;
      if (!image) {
        throw new Error(`load returned no data for ${name}`);
      }
      encoded = cache.encode(name, variant, { etag, image }, async () => {
        if (policy.redirects) {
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
      return BAD_REQUEST;
    }
    return 'data' in result
      ? {
          status: 200,
          body: result.data,
          format,
          etag,
          tag: variantTag(etag, variant),
        }
      : { status: 302, body: '', width: result.redirectTo, quality };
  };

  const outcomeOf = async (
    url: URL,
    headers: Record<string, string>,
    input: I
  ): Promise<Outcome> => {
    // 0.0.4 refuses a request without a width first, then its source, then its quality.
    const width = parseInt(url.searchParams.get('size') ?? '', 10);
    if (!width) {
      return BAD_REQUEST;
    }
    const source = policy.source(url, headers, input);
    if (typeof source === 'string') {
      return { status: 400, body: source };
    }
    const variant = pickVariant(
      config,
      width,
      headers['accept'],
      url.searchParams.get('quality')
    );
    // Only a redirect leads to a width outside `sizes`: the image's own.
    if (!variant || !(variant.listed || policy.redirects)) {
      return BAD_REQUEST;
    }
    const ifNoneMatch = policy.revalidates
      ? headers['if-none-match']
      : undefined;
    try {
      return await serve(source, variant, ifNoneMatch);
    } catch (error) {
      if (policy.rejects) {
        throw error;
      }
      console.error(error);
      return BAD_REQUEST;
    }
  };

  return async (input: I): Promise<PrivateOptimizerResult> => {
    const url = parseUrl(input.url);
    const headers = input.headers ? parseHeaders(input.headers) : {};
    const outcome = await outcomeOf(url, headers, input);
    const { status, body } = outcome;
    return { status, body, headers: policy.headers(outcome, url) };
  };
};
