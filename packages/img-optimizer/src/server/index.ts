import { defu } from 'defu';
import { appHost } from './http.js';
import { loadBuffer } from './loadBuffer.js';
import { createPipeline } from './pipeline.js';
import {
  Format,
  OptimizerInput,
  OptimizerOptions,
  OptimizerResult,
  PrivateOptimizerInput,
  PrivateOptimizerOptions,
} from './types.js';

const DEFAULTS = {
  sizes: [360, 640, 1024, 1280, 1600, 1920, 2560, 3840],
  cacheSizeMb: 50,
  formats: [
    { format: 'avif', quality: 45 },
    { format: 'webp', quality: 65 },
  ] as Format[],
};
const PUBLIC_DEFAULTS = { ...DEFAULTS, domains: ['localhost'] };

/** Optimizes the `?src=` images anyone may see. */
export const createOptimizer = (options?: OptimizerOptions) => {
  const config = defu(options, PUBLIC_DEFAULTS);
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
    }
  );
  // Only a 304 has no body, and a public image is never answered with one.
  return optimize as (input: OptimizerInput) => Promise<OptimizerResult>;
};

/** Optimizes the images `load` reads, for routes the app guards. */
export const createPrivateOptimizer = (options?: PrivateOptimizerOptions) => {
  const config = defu(options, DEFAULTS);
  return createPipeline<PrivateOptimizerInput>(
    config,
    'private',
    (url, _headers, input) => {
      const load = input.load ?? config.load;
      if (!load) {
        throw new Error('createPrivateOptimizer needs a `load`');
      }
      const src = url.pathname;
      return { name: src, load: etag => load(src, etag) };
    }
  );
};
