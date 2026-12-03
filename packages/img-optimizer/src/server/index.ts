import { validateHeaderValue } from 'node:http';
import { ImageCache } from './cache.js';
import { OptimizedImage } from './image.js';
import {
  LoadedImage,
  OptimizerInput,
  OptimizerOptions,
  OptimizerResult,
} from './types.js';
import { loadBuffer, parseHeaders, parseUrl } from './utils.js';

// One entity tag of an If-None-Match list: `*`, or a quoted tag, weak or not, which may hold commas.
const ENTITY_TAG = /(?:^|,)\s*(?:(?:W\/)?("[^"]*")|(\*))(?=\s*(?:,|$))/g;
// The scheme and host of a full url string: what follows is its path as written.
const ORIGIN = /^[a-z][a-z\d+.-]*:\/\/[^/?\\]*/i;
// Two leading slashes would send a redirect to another host.
const LEADING_SLASHES = /^\/+/;
const BAD_REQUEST = 'Bad request';
const PRIVATE_TEXT = {
  'Content-Type': 'text/plain',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};

/** Reads one source: given the etag the cache holds, it may answer without the data. */
type Read = (etag?: string) => Promise<LoadedImage | null>;

/** Optimizes the `?src=` images anyone may see, and through `load` the images of routes the app guards. */
export const createOptimizer = ({
  load: optimizerLoad,
  loadStaticAsset: optimizerLoadStaticAsset,
  sizes = [360, 640, 1024, 1280, 1600, 1920, 2560, 3840],
  qualities = [],
  cacheSizeMb = 50,
  formats = [
    { format: 'avif', quality: 45 },
    { format: 'webp', quality: 65 },
  ],
  domains = ['localhost'],
}: OptimizerOptions = {}) => {
  const cache = new ImageCache(cacheSizeMb * 1024 * 1024);
  const loading = new Map<string, Promise<OptimizedImage | null>>();

  /** The image at its current etag: cached while `read` says it is current. */
  const refresh = async (key: string, read: Read) => {
    const cached = cache.get(key);
    const loaded = await read(cached?.etag);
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
    // The etag goes into a quoted ETag header.
    validateHeaderValue('ETag', loaded.etag);
    if (loaded.etag.includes('"')) {
      throw new Error(`load returned an etag with a quote for ${key}`);
    }
    const image = new OptimizedImage(loaded.etag, loaded.data);
    // Only an image sharp can read is kept: data it cannot read is read again next time.
    await image.width();
    cache.set(key, image);
    return image;
  };

  /** Simultaneous requests for one source share its read. */
  const current = (key: string, read: Read) => {
    let pending = loading.get(key);
    if (!pending) {
      pending = refresh(key, read).finally(() => loading.delete(key));
      loading.set(key, pending);
    }
    return pending;
  };

  return async (input: OptimizerInput): Promise<OptimizerResult> => {
    // A request served through a `load` is private.
    const load = input.load ?? optimizerLoad;
    const text = (status: number, body: string) => ({
      status,
      body,
      headers: load ? { ...PRIVATE_TEXT } : {},
    });
    let url: URL;
    try {
      url = parseUrl(input.url);
    } catch {
      return text(400, BAD_REQUEST);
    }
    try {
      const headers = parseHeaders(input.headers);
      const width = Number(url.searchParams.get('size'));
      const listed = sizes.includes(width);
      if (!Number.isInteger(width) || width <= 0 || (load && !listed)) {
        return text(400, BAD_REQUEST);
      }

      // A private image is the one at the request's path, a public one its `?src=`.
      const src = load ? url.pathname : url.searchParams.get('src');
      if (!src) {
        return text(400, BAD_REQUEST);
      }
      let read: Read;
      if (load) {
        // A path the URL parser rewrites (`\`, `..`) could name one image to the app's route and another to the cache.
        if (
          typeof input.url === 'string' &&
          input.url.replace(ORIGIN, '').split('?')[0] !== src
        ) {
          return text(400, BAD_REQUEST);
        }
        read = async etag => load(src, etag);
      } else {
        // A path is the app's own image, on the host and port the request came to.
        const app = new URL(`http://${headers['host'] || url.host}`);
        // Checked as a whole: a src like `//other.host/..` is still a path on this host.
        const { hostname } = src.startsWith('/') ? app : new URL(src);
        const allowed =
          domains === true ||
          domains.some(d => hostname === d || hostname.endsWith(`.${d}`));
        if (!allowed) {
          return text(
            400,
            `${BAD_REQUEST}, the domain ${hostname} is not allowed`
          );
        }
        const port = Number(url.port || app.port || process.env.PORT);
        const loadStaticAsset =
          input.loadStaticAsset ?? optimizerLoadStaticAsset;
        // A public image never changes: once cached, it is not read again.
        read = async etag =>
          etag === undefined
            ? {
                etag: '',
                data: await loadBuffer({
                  src,
                  headers,
                  loadStaticAsset,
                  port: port || undefined,
                }),
              }
            : { etag };
      }

      // A request without an Accept header is answered as one that accepts webp.
      const accept = headers['accept'] ?? 'webp';
      const { format, quality: formatQuality } =
        formats.find(f => accept.includes(f.format)) || formats[0];
      // Only listed qualities are encoded apart, which bounds what a ?quality= sweep can cache.
      const asked = Number(url.searchParams.get('quality'));
      const quality = qualities.includes(asked) ? asked : formatQuality;

      const key = `${load ? 'private' : 'public'}:${src}`;
      const image = await current(key, read);
      if (!image) {
        return text(404, 'Not found');
      }

      let cacheHeaders: Record<string, string>;
      if (load) {
        const tag = `"${image.etag}-${format}-${width}-${quality}"`;
        cacheHeaders = {
          ETag: `W/${tag}`,
          'Cache-Control':
            url.searchParams.get('v') === image.etag
              ? 'private, max-age=86400'
              : 'private, no-cache',
          Vary: 'Accept',
        };
        const held = (headers['if-none-match'] ?? '').matchAll(ENTITY_TAG);
        if (Array.from(held).some(([, quoted]) => !quoted || quoted === tag)) {
          return { status: 304, body: null, headers: cacheHeaders };
        }
        cacheHeaders['X-Content-Type-Options'] = 'nosniff';
      } else {
        // A public image is also served at its own width, where a wider request is sent.
        const own = await image.width();
        if (!listed && width !== own) {
          return text(400, BAD_REQUEST);
        }
        if (width > own) {
          const askedParam = url.searchParams.get('quality');
          const location =
            url.pathname.replace(LEADING_SLASHES, '/') +
            `?src=${encodeURIComponent(src)}&size=${own}` +
            (askedParam ? `&quality=${encodeURIComponent(askedParam)}` : '');
          return { status: 302, body: '', headers: { Location: location } };
        }
        cacheHeaders = {
          'Cache-Control': 'public, max-age=31536000, immutable',
        };
      }

      const body = await image
        .variant(format, width, quality)
        .catch((error: unknown) => {
          // Data sharp could open but not decode is read again next time.
          cache.delete(key, image);
          throw error;
        });
      cache.trim();
      return {
        status: 200,
        body,
        headers: { 'Content-Type': `image/${format}`, ...cacheHeaders },
      };
    } catch (error) {
      console.error(error);
      return load ? text(500, 'Internal server error') : text(400, BAD_REQUEST);
    }
  };
};
