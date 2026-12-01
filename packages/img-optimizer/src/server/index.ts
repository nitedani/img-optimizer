import { defu } from 'defu';
import { createPipeline } from './pipeline.js';
import { privatePolicy, publicPolicy } from './policies.js';
import {
  Format,
  OptimizerInput,
  OptimizerOptions,
  OptimizerResult,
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
  const optimize = createPipeline(config, publicPolicy(config));
  // Only a 304 has no body, and a public image is never answered with one.
  return optimize as (input: OptimizerInput) => Promise<OptimizerResult>;
};

/** Optimizes the images `load` reads, for routes the app guards. */
export const createPrivateOptimizer = (options?: PrivateOptimizerOptions) => {
  const config = defu(options, DEFAULTS);
  return createPipeline(config, privatePolicy(config));
};
