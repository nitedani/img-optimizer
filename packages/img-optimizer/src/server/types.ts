export type ImageBytes = Buffer | ArrayBuffer | Uint8Array;

export interface LoadedImage {
  /** Changes whenever the image does, e.g. its S3 ETag without the quotes. */
  etag: string;
  /** Left out when `etag` is still current. */
  data?: ImageBytes;
}

/**
 * `etag` is the source ETag from the cache or the browser's If-None-Match;
 * `null` answers 404.
 */
export type ImageLoader = (
  src: string,
  etag?: string
) => LoadedImage | null | Promise<LoadedImage | null>;

export type StaticAssetLoader = (
  src: string
) => Buffer | ArrayBuffer | Promise<Buffer | ArrayBuffer>;

export interface Format {
  format: 'webp' | 'avif';
  quality: number;
}
export interface OptimizerOptions {
  loadStaticAsset?: StaticAssetLoader;
  formats?: Format[];
  cacheSizeMb?: number;
  sizes?: number[];
  /** `?quality=` values cached apart; other values share one cached copy. */
  qualities?: readonly number[];
  domains?: string[] | true;
}

export interface OptimizerResult {
  body: string | Buffer;
  headers: Record<string, string>;
  status: number;
}

export interface OptimizerInput {
  url: string | URL;
  headers?: Record<string, string | string[] | undefined> | Headers;
  loadStaticAsset?: StaticAssetLoader;
}

export interface PrivateOptimizerOptions
  extends Omit<OptimizerOptions, 'loadStaticAsset' | 'domains'> {
  /** Reads the image at the request's pathname, for a route the app guards. */
  load?: ImageLoader;
}

export interface PrivateOptimizerInput
  extends Omit<OptimizerInput, 'loadStaticAsset'> {
  /** Reads this request's image, in place of the optimizer's `load`. */
  load?: ImageLoader;
}

export interface PrivateOptimizerResult extends Omit<OptimizerResult, 'body'> {
  /** null on a 304; treat a returned Buffer as read-only. */
  body: string | Buffer | null;
}
