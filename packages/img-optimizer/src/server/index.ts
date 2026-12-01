import { defu } from 'defu';
import { ImageCache } from './cache.js';
import { createPipeline } from './pipeline.js';
import { privateOptimizer } from './private.js';
import { publicOptimizer } from './public.js';
import { parseHeaders, parseUrl } from './request.js';
import {
  OptimizerOptions,
  Format,
  OptimizerResult,
  OptimizerInput,
  ImageLoader,
  LoadMayBeGiven,
  Optimize,
  PrivateOptimizerResult,
} from './types.js';

const BYTES_PER_MB = 1024 * 1024;
const DEFAULTS = {
  sizes: [360, 640, 1024, 1280, 1600, 1920, 2560, 3840],
  cacheSizeMb: 50,
  formats: [
    { format: 'avif', quality: 45 },
    { format: 'webp', quality: 65 },
  ] as Format[],
  domains: ['localhost'],
};

export function createOptimizer(
  options: OptimizerOptions & { load: ImageLoader }
): (input: OptimizerInput) => Promise<PrivateOptimizerResult>;
export function createOptimizer<T extends OptimizerOptions>(
  options: T & LoadMayBeGiven<T>
): (input: OptimizerInput) => Promise<OptimizerResult | PrivateOptimizerResult>;
export function createOptimizer(
  options?: OptimizerOptions & { load?: undefined }
): Optimize;
export function createOptimizer(options?: OptimizerOptions) {
  const config = defu(options, DEFAULTS);

  const cache = new ImageCache(config.cacheSizeMb * BYTES_PER_MB);
  const pipeline = createPipeline(config, cache);
  const optimizePublic = publicOptimizer(config, pipeline);
  const optimizePrivate = privateOptimizer(pipeline);

  // A request with a `load` is the app's own; any other is a public `?src=` one.
  return async (input: OptimizerInput) => {
    const url = parseUrl(input.url);
    const headers = input.headers ? parseHeaders(input.headers) : {};
    const load = input.load ?? config.load;
    return load
      ? optimizePrivate(url, headers, load)
      : optimizePublic(
          url,
          headers,
          input.loadStaticAsset ?? config.loadStaticAsset
        );
  };
}
