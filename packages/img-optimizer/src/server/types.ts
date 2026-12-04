export type ImageBytes = Buffer | ArrayBuffer | Uint8Array;

export interface LoadedImage {
  /** Changes whenever the image does, e.g. its S3 ETag without the quotes. */
  etag: string;
  /** Left out when `etag` is still current. */
  data?: ImageBytes;
}

/** `etag` is the one the cache holds, if any; `null` answers 404. */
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
  /** Reads the image at the request's pathname; a request it serves is private. */
  load?: ImageLoader;
  loadStaticAsset?: StaticAssetLoader;
  formats?: readonly Format[];
  cacheSizeMb?: number;
  sizes?: readonly number[];
  /** `?quality=` values served as asked; any other is served at the format's quality. */
  qualities?: readonly number[];
  domains?: readonly string[] | true;
}

export interface OptimizerResult {
  /** null on a 304; treat a returned Buffer as read-only. */
  body: string | Buffer | null;
  headers: Record<string, string>;
  status: number;
}

export interface OptimizerInput {
  url: string | URL;
  headers?: Record<string, string | string[] | undefined> | Headers;
  loadStaticAsset?: StaticAssetLoader;
  /** Reads this request's image, in place of the optimizer's `load`. */
  load?: ImageLoader;
}
