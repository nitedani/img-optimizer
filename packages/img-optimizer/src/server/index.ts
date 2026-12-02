import { createDefu } from 'defu';
import { validateHeaderValue } from 'node:http';
import { createCache, Load } from './cache.js';
import {
  appHost,
  browserEtag,
  parseEntityTags,
  parseHeaders,
  parseUrl,
  pickFormat,
  redirectLocation,
  variantTag,
  writtenPath,
} from './http.js';
import { loadBuffer } from './loadBuffer.js';
import {
  Format,
  OptimizerInput,
  OptimizerOptions,
  OptimizerResult,
  PrivateOptimizerInput,
  PrivateOptimizerOptions,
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
const DEFAULTS = {
  sizes: [360, 640, 1024, 1280, 1600, 1920, 2560, 3840],
  cacheSizeMb: 50,
  formats: [
    { format: 'avif', quality: 45 },
    { format: 'webp', quality: 65 },
  ] as Format[],
};
const PUBLIC_DEFAULTS = { ...DEFAULTS, domains: ['localhost'] };
// defu puts a given array in front of the default one; this replaces it.
const replaceDefaults = createDefu((config, key, value) => {
  if (Array.isArray(value)) {
    config[key] = value;
    return true;
  }
});

const privateHeaders = (url: URL, etag: string, variant: string) => ({
  ETag: `W/${variantTag(etag, variant)}`,
  'Cache-Control':
    url.searchParams.get('v') === etag ? KEPT_FOR_A_DAY : REVALIDATED,
  Vary: 'Accept',
});

/** The one path every image takes: validate, check source etag, serve 304/cached variant/encode. */
const createPipeline = <I extends Pick<OptimizerInput, 'url' | 'headers'>>(
  config: typeof DEFAULTS & Pick<OptimizerOptions, 'qualities'>,
  mode: 'public' | 'private',
  resolveSource: (
    url: URL,
    headers: Record<string, string>,
    input: I
  ) => { name: string; load: Load } | string
) => {
  const isPrivate = mode === 'private';
  const cache = createCache(config.cacheSizeMb * BYTES_PER_MB);
  const text = (status: number, body: string) => ({
    status,
    body,
    headers: isPrivate ? { ...PRIVATE_TEXT_HEADERS } : {},
  });

  return async (input: I): Promise<PrivateOptimizerResult> => {
    try {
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
      const { format, quality: defaultQuality } = pickFormat(
        config.formats,
        headers['accept']
      );
      const askedQuality = url.searchParams.get('quality');
      const quality = askedQuality
        ? parseInt(askedQuality, 10)
        : defaultQuality;
      const listed = config.sizes.includes(width);
      // Only a redirect leads to a width outside `sizes`: the image's own.
      if (
        !(quality >= MIN_QUALITY && quality <= MAX_QUALITY) ||
        (!listed && isPrivate)
      ) {
        return text(400, 'Bad request');
      }
      // Omitted and unlisted qualities share a slot, bounding a ?quality= sweep.
      const listedQuality = config.qualities?.includes(quality);
      const slot = listedQuality ? quality : DEFAULT_SLOT;
      // 0.0.4's public slot holds the first quality asked for; a private one, the format's.
      const encodeQuality =
        listedQuality || !isPrivate ? quality : defaultQuality;
      const variant = `${format}-${width}-${slot}`;
      const { name, load } = source;
      const tags = isPrivate ? parseEntityTags(headers['if-none-match']) : [];
      // An etag the cache or the browser holds lets load answer without the data.
      let read = await cache.read(
        name,
        cache.etag(name, variant) ?? browserEtag(tags, variant),
        load
      );
      if (!read) {
        return text(404, 'Not found');
      }
      validateHeaderValue('ETag', read.etag);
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
          return image.encode(format, width, encodeQuality);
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
      return {
        status: 200,
        body: result,
        headers: {
          'Content-Type': `image/${format}`,
          ...(isPrivate
            ? { ...privateHeaders(url, read.etag, variant), ...NO_SNIFF }
            : { 'Cache-Control': KEPT_FOR_A_YEAR }),
        },
      };
    } catch (error) {
      console.error(error);
      return isPrivate
        ? text(500, 'Internal server error')
        : text(400, 'Bad request');
    }
  };
};

/** Optimizes the `?src=` images anyone may see. */
export const createOptimizer = (options?: OptimizerOptions) => {
  const config = replaceDefaults(options ?? {}, PUBLIC_DEFAULTS);
  const optimize = createPipeline<OptimizerInput>(
    config,
    'public',
    (url, headers, input) => {
      const src = url.searchParams.get('src');
      if (!src) {
        return 'Bad request';
      }
      // A path is the app's own image, on the host and port the request came to.
      const { host, port } = appHost(url, headers['host'], process.env.PORT);
      const { hostname } = new URL(
        src.startsWith('/') ? `http://${host}${src}` : src
      );
      const { domains } = config;
      if (
        domains !== true &&
        (!Array.isArray(domains) || !domains.some(d => hostname.endsWith(d)))
      ) {
        return `Bad request, the domain ${hostname} is not allowed`;
      }
      const loadStaticAsset = input.loadStaticAsset ?? config.loadStaticAsset;
      return {
        name: src,
        // Its etag is always '': asked with the etag the cache holds, there is nothing to read.
        load: async etag =>
          etag === ''
            ? { etag }
            : {
                etag: '',
                data: await loadBuffer({ src, headers, loadStaticAsset, port }),
              },
      };
    }
  );
  // Only a 304 has no body, and a public image is never answered with one.
  return optimize as (input: OptimizerInput) => Promise<OptimizerResult>;
};

/** Optimizes the images `load` reads, for routes the app guards. */
export const createPrivateOptimizer = (options?: PrivateOptimizerOptions) => {
  const config = replaceDefaults(options ?? {}, DEFAULTS);
  return createPipeline<PrivateOptimizerInput>(
    config,
    'private',
    (url, _headers, input) => {
      const load = input.load ?? config.load;
      if (!load) {
        throw new Error('createPrivateOptimizer needs a `load`');
      }
      const src = url.pathname;
      // A path the URL parser rewrites (`\`, `..`) could name one image to the app's route and another to the cache.
      if (typeof input.url === 'string' && writtenPath(input.url) !== src) {
        return 'Bad request';
      }
      return { name: src, load: etag => load(src, etag) };
    }
  );
};
