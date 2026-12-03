import { validateHeaderValue } from 'node:http';
import { ImageCache } from './cache.js';
import {
  appHost,
  matchesTag,
  parseHeaders,
  parseUrl,
  pickFormat,
  redirectLocation,
  writtenPath,
} from './http.js';
import { OptimizedImage } from './image.js';
import { loadBuffer } from './loadBuffer.js';
import {
  Format,
  LoadedImage,
  OptimizerInput,
  OptimizerOptions,
  OptimizerResult,
} from './types.js';

const BYTES_PER_MB = 1024 * 1024;
const BAD_REQUEST = 'Bad request';
const NOT_FOUND = 'Not found';
const SERVER_ERROR = 'Internal server error';
const KEPT_FOR_A_YEAR = 'public, max-age=31536000, immutable';
const KEPT_FOR_A_DAY = 'private, max-age=86400';
const REVALIDATED = 'private, no-cache';
const NO_SNIFF = { 'X-Content-Type-Options': 'nosniff' };
const PRIVATE_TEXT = {
  'Content-Type': 'text/plain',
  'Cache-Control': 'private, no-store',
  ...NO_SNIFF,
};
const DEFAULTS = {
  sizes: [360, 640, 1024, 1280, 1600, 1920, 2560, 3840],
  qualities: [] as readonly number[],
  cacheSizeMb: 50,
  formats: [
    { format: 'avif', quality: 45 },
    { format: 'webp', quality: 65 },
  ] as Format[],
  domains: ['localhost'] as string[] | true,
};

/** Reads one source: with the etag held of it, it may answer without the data. */
type Source = {
  key: string;
  load: (etag?: string) => Promise<LoadedImage | null>;
};

/** Optimizes the `?src=` images anyone may see, and through `load` the images of routes the app guards. */
export const createOptimizer = (options: OptimizerOptions = {}) => {
  const given = Object.entries(options).filter(([, v]) => v !== undefined);
  const config = {
    ...DEFAULTS,
    ...(Object.fromEntries(given) as OptimizerOptions),
  };
  const cache = new ImageCache(config.cacheSizeMb * BYTES_PER_MB);
  const loading = new Map<string, Promise<OptimizedImage | null>>();

  /** The image at its current etag: cached while `load` says it is current. */
  const refresh = async ({ key, load }: Source) => {
    const cached = cache.get(key);
    const loaded = await load(cached?.etag);
    if (!loaded) {
      cache.delete(key);
      return null;
    }
    if (cached && loaded.etag === cached.etag) {
      return cached;
    }
    if (!loaded.data) {
      throw new Error(`load returned no data for ${key}`);
    }
    validateHeaderValue('ETag', loaded.etag);
    const image = new OptimizedImage(loaded.etag, loaded.data);
    // Only an image sharp can read is kept: data it cannot read is read again next time.
    await image.width();
    cache.set(key, image);
    return image;
  };

  /** Simultaneous requests for one source share its load. */
  const current = (source: Source) => {
    let pending = loading.get(source.key);
    if (!pending) {
      pending = refresh(source).finally(() => loading.delete(source.key));
      loading.set(source.key, pending);
    }
    return pending;
  };

  /** The image at the request's pathname, read by `load`. */
  const privateSource = (
    url: URL,
    input: OptimizerInput,
    load: NonNullable<OptimizerOptions['load']>
  ): Source | string => {
    const src = url.pathname;
    // A path the URL parser rewrites (`\`, `..`) could name one image to the app's route and another to the cache.
    if (typeof input.url === 'string' && writtenPath(input.url) !== src) {
      return BAD_REQUEST;
    }
    return { key: `private:${src}`, load: async etag => load(src, etag) };
  };

  /** The `?src=` image, fetched from its URL or read from the app. It never changes, so once cached it is not read again. */
  const publicSource = (
    url: URL,
    headers: Record<string, string>,
    input: OptimizerInput
  ): Source | string => {
    const src = url.searchParams.get('src');
    if (!src) {
      return BAD_REQUEST;
    }
    // A path is the app's own image, on the host and port the request came to.
    const { host, port } = appHost(url, headers['host'], process.env.PORT);
    const { hostname } = new URL(
      src.startsWith('/') ? `http://${host}${src}` : src
    );
    const { domains } = config;
    if (domains !== true && !domains.some(d => hostname.endsWith(d))) {
      return `${BAD_REQUEST}, the domain ${hostname} is not allowed`;
    }
    const loadStaticAsset = input.loadStaticAsset ?? config.loadStaticAsset;
    return {
      key: `public:${src}`,
      load: async etag =>
        etag === undefined
          ? {
              etag: '',
              data: await loadBuffer({ src, headers, loadStaticAsset, port }),
            }
          : { etag },
    };
  };

  return async (input: OptimizerInput): Promise<OptimizerResult> => {
    // A request served through a `load` is private.
    const load = input.load ?? config.load;
    const text = (status: number, body: string) => ({
      status,
      body,
      headers: load ? { ...PRIVATE_TEXT } : {},
    });
    try {
      const url = parseUrl(input.url);
      const headers = parseHeaders(input.headers);
      const width = parseInt(url.searchParams.get('size') ?? '', 10);
      const listed = config.sizes.includes(width);
      if (!width || (load && !listed)) {
        return text(400, BAD_REQUEST);
      }
      const source = load
        ? privateSource(url, input, load)
        : publicSource(url, headers, input);
      if (typeof source === 'string') {
        return text(400, source);
      }
      const { format, quality: formatQuality } = pickFormat(
        config.formats,
        headers['accept']
      );
      // Only listed qualities are encoded apart, which bounds what a ?quality= sweep can cache.
      const asked = Number(url.searchParams.get('quality'));
      const quality = config.qualities.includes(asked) ? asked : formatQuality;

      const image = await current(source);
      if (!image) {
        return text(404, NOT_FOUND);
      }

      let cacheHeaders: Record<string, string> = {
        'Cache-Control': KEPT_FOR_A_YEAR,
      };
      if (load) {
        const tag = `"${image.etag}-${format}-${width}-${quality}"`;
        cacheHeaders = {
          ETag: `W/${tag}`,
          'Cache-Control':
            url.searchParams.get('v') === image.etag
              ? KEPT_FOR_A_DAY
              : REVALIDATED,
          Vary: 'Accept',
        };
        if (matchesTag(headers['if-none-match'], tag)) {
          return { status: 304, body: null, headers: cacheHeaders };
        }
        cacheHeaders = { ...cacheHeaders, ...NO_SNIFF };
      } else {
        // A public image is also served at its own width, where a wider request is sent.
        const own = await image.width();
        if (!listed && width !== own) {
          return text(400, BAD_REQUEST);
        }
        if (width > own) {
          return {
            status: 302,
            body: '',
            headers: { Location: redirectLocation(url, own) },
          };
        }
      }
      const body = await image.variant(format, width, quality);
      cache.trim();
      return {
        status: 200,
        body,
        headers: { 'Content-Type': `image/${format}`, ...cacheHeaders },
      };
    } catch (error) {
      console.error(error);
      return load ? text(500, SERVER_ERROR) : text(400, BAD_REQUEST);
    }
  };
};
