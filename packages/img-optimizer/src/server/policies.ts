import { appHost, redirectLocation } from './http.js';
import { loadBuffer } from './loadBuffer.js';
import { Policy } from './pipeline.js';
import {
  OptimizerInput,
  OptimizerOptions,
  PrivateOptimizerInput,
  PrivateOptimizerOptions,
} from './types.js';

const KEPT_FOR_A_YEAR = 'public, max-age=31536000, immutable';
const KEPT_FOR_A_DAY = 'private, max-age=86400';
const REVALIDATED = 'private, no-cache';
const NEVER_KEPT = 'private, no-store';
const NO_SNIFF = { 'X-Content-Type-Options': 'nosniff' };

/**
 * A `?src=` image of the app or of an allowed domain, for anyone: it never
 * changes, so browsers and shared caches keep it for a year.
 */
export const publicPolicy = (
  config: OptimizerOptions
): Policy<OptimizerInput> => ({
  redirects: true,
  revalidates: false,
  rejects: false,

  source(url, headers, input) {
    const src = url.searchParams.get('src');
    if (!src) {
      return 'Bad request';
    }
    // A path is the app's own image, on the host and port the request came to.
    const { host, port } = appHost(url, headers['host'], process.env.PORT);
    const { hostname } = new URL(
      src.startsWith('/') ? `http://${host}${src}` : src
    );
    const allowedDomains = config.domains;
    if (allowedDomains !== true) {
      const isAllowed =
        Array.isArray(allowedDomains) &&
        allowedDomains.some(domain => hostname.endsWith(domain));
      if (!isAllowed) {
        return `Bad request, the domain ${hostname} is not allowed`;
      }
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
  },

  headers(outcome, url): Record<string, string> {
    if (outcome.status === 200) {
      return {
        'Content-Type': `image/${outcome.format}`,
        'Cache-Control': KEPT_FOR_A_YEAR,
      };
    }
    if (outcome.status === 302) {
      const { width, quality } = outcome;
      return { Location: redirectLocation(url, width, quality) };
    }
    return {};
  },
});

/**
 * The image the app's `load` reads at the request's pathname, for a request
 * the app has authorized: kept by that browser only, which asks again each
 * time and gets a 304 while its copy is current.
 */
export const privatePolicy = (
  config: PrivateOptimizerOptions
): Policy<PrivateOptimizerInput> => ({
  redirects: false,
  revalidates: true,
  rejects: true,

  source(url, headers, input) {
    const load = input.load ?? config.load;
    if (!load) {
      throw new Error('createPrivateOptimizer needs a `load`');
    }
    const src = url.pathname;
    return { name: src, load: etag => load(src, etag) };
  },

  headers(outcome, url) {
    if (outcome.status !== 200 && outcome.status !== 304) {
      return {
        'Content-Type': 'text/plain',
        'Cache-Control': NEVER_KEPT,
        ...NO_SNIFF,
      };
    }
    const headers = {
      ETag: `W/${outcome.tag}`,
      'Cache-Control':
        url.searchParams.get('v') === outcome.etag
          ? KEPT_FOR_A_DAY
          : REVALIDATED,
      Vary: 'Accept',
    };
    return outcome.status === 304
      ? headers
      : { ...headers, 'Content-Type': `image/${outcome.format}`, ...NO_SNIFF };
  },
});
