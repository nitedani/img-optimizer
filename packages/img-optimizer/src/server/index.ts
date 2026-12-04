import { ImageCache } from './cache.js';
import {
  assertValidEtag,
  buildRedirectLocation,
  hasRewrittenPath,
  isDomainAllowed,
  matchesIfNoneMatch,
  negotiateFormatAndQuality,
  normalizeHeaders,
  parsePositiveInteger,
  parseRequestUrl,
} from './http.js';
import { OptimizedImage } from './image.js';
import { OptimizerInput, OptimizerOptions, OptimizerResult } from './types.js';
import { loadBuffer } from './utils.js';

const BAD_REQUEST = 'Bad request';
const PRIVATE_TEXT = {
  'Content-Type': 'text/plain',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};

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

  return async (input: OptimizerInput): Promise<OptimizerResult> => {
    const load = input.load ?? optimizerLoad;
    const text = (status: number, body: string): OptimizerResult => ({
      status,
      body,
      headers: load ? { ...PRIVATE_TEXT } : {},
    });

    const url = parseRequestUrl(input.url);
    if (!url) {
      return text(400, BAD_REQUEST);
    }

    try {
      const headers = normalizeHeaders(input.headers);
      const width = parsePositiveInteger(url.searchParams.get('size'));
      const listed = width !== null && sizes.includes(width);
      if (!width || (load && !listed)) {
        return text(400, BAD_REQUEST);
      }

      const src = load ? url.pathname : url.searchParams.get('src');
      if (!src) {
        return text(400, BAD_REQUEST);
      }

      const key = `${load ? 'private' : 'public'}:${src}`;
      let image: OptimizedImage | null;
      if (load) {
        if (hasRewrittenPath(input.url, src)) {
          return text(400, BAD_REQUEST);
        }
        image = await cache.revalidate(key, async etag => {
          const loaded = await load(src, etag);
          if (loaded && loaded.etag !== etag) {
            assertValidEtag(loaded.etag, src);
          }
          return loaded;
        });
      } else {
        const app = new URL(`http://${headers['host'] || url.host}`);
        const { hostname } = src.startsWith('/') ? app : new URL(src);
        if (!isDomainAllowed(hostname, domains)) {
          return text(
            400,
            `${BAD_REQUEST}, the domain ${hostname} is not allowed`
          );
        }
        const port = Number(url.port || app.port || process.env.PORT);
        const loadStaticAsset =
          input.loadStaticAsset ?? optimizerLoadStaticAsset;
        image = await cache.getOrLoad(key, () =>
          loadBuffer({
            src,
            headers,
            loadStaticAsset,
            port: port || undefined,
          })
        );
      }

      const { format, quality } = negotiateFormatAndQuality(
        headers['accept'],
        url.searchParams.get('quality'),
        formats,
        qualities
      );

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
        if (matchesIfNoneMatch(headers['if-none-match'], tag)) {
          return { status: 304, body: null, headers: cacheHeaders };
        }
        cacheHeaders['X-Content-Type-Options'] = 'nosniff';
      } else {
        const own = image.width;
        if (!listed && width !== own) {
          return text(400, BAD_REQUEST);
        }
        if (width > own) {
          return {
            status: 302,
            body: '',
            headers: {
              Location: buildRedirectLocation(
                url.pathname,
                src,
                own,
                url.searchParams.get('quality')
              ),
            },
          };
        }
        cacheHeaders = {
          'Cache-Control': 'public, max-age=31536000, immutable',
        };
      }

      const body = await cache.encode(key, image, format, width, quality);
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
