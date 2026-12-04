import { ImageCache } from './cache.js';
import { optimizePrivateImage } from './private.js';
import { optimizePublicImage } from './public.js';
import {
  Format,
  OptimizerInput,
  OptimizerOptions,
  OptimizerResult,
} from './types.js';

export type {
  Format,
  ImageBytes,
  ImageLoader,
  LoadedImage,
  OptimizerInput,
  OptimizerOptions,
  OptimizerResult,
  StaticAssetLoader,
} from './types.js';

const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_CACHE_SIZE_MB = 50;
const DEFAULT_SIZES: readonly number[] = [
  360, 640, 1024, 1280, 1600, 1920, 2560, 3840,
];
const DEFAULT_FORMATS: readonly Format[] = [
  { format: 'avif', quality: 45 },
  { format: 'webp', quality: 65 },
];
const DEFAULT_DOMAINS: readonly string[] = ['localhost'];

/** Optimizes public `?src=` images, or private route images when given a `load` callback. */
export const createOptimizer = (options: OptimizerOptions = {}) => {
  const {
    load: defaultLoad,
    loadStaticAsset: defaultLoadStaticAsset,
    sizes = DEFAULT_SIZES,
    qualities = [],
    cacheSizeMb = DEFAULT_CACHE_SIZE_MB,
    formats = DEFAULT_FORMATS,
    domains = DEFAULT_DOMAINS,
  } = options;

  const config = {
    cache: new ImageCache(cacheSizeMb * BYTES_PER_MB),
    sizes,
    qualities,
    formats,
    domains,
  };

  return (input: OptimizerInput): Promise<OptimizerResult> => {
    const load = input.load ?? defaultLoad;
    if (load) {
      return optimizePrivateImage(config, input, load);
    }
    return optimizePublicImage(
      config,
      input,
      input.loadStaticAsset ?? defaultLoadStaticAsset
    );
  };
};
