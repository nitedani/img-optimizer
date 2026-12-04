import got from 'got';
import { ImageCache } from './cache.js';
import {
  buildRedirectLocation,
  isDomainAllowed,
  negotiateFormatAndQuality,
  normalizeHeaders,
  parsePositiveInteger,
  parseRequestUrl,
} from './http.js';
import {
  Format,
  ImageBytes,
  OptimizerInput,
  OptimizerResult,
  StaticAssetLoader,
} from './types.js';

const PUBLIC_IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export interface PublicOptimizerConfig {
  cache: ImageCache;
  sizes: readonly number[];
  qualities: readonly number[];
  formats: readonly Format[];
  domains: readonly string[] | true;
}

const badRequest = (body = 'Bad request'): OptimizerResult => ({
  status: 400,
  body,
  headers: {},
});

const resolveSourceHost = (
  src: string,
  requestUrl: URL,
  headers: Record<string, string>
): { hostname: string; port?: number } | null => {
  try {
    // Local paths belong to the app's own host and port; `//other.host/...` is still treated as a path here.
    const appUrl = new URL(`http://${headers['host'] || requestUrl.host}`);
    const { hostname } = src.startsWith('/') ? appUrl : new URL(src);
    const port = Number(requestUrl.port || appUrl.port || process.env.PORT);
    return { hostname, port: port || undefined };
  } catch {
    return null;
  }
};

/** Loads a public image's raw bytes from a remote URL, `loadStaticAsset`, or the local app server. */
const fetchPublicBytes = async (
  src: string,
  headers: Record<string, string>,
  loadStaticAsset?: StaticAssetLoader,
  port?: number
): Promise<ImageBytes> => {
  if (!src.startsWith('/')) {
    return (await got(src)).rawBody;
  }
  if (loadStaticAsset) {
    return loadStaticAsset(src);
  }
  if (port) {
    try {
      const response = await got(`http://localhost:${port}${src}`, {
        headers: headers['cookie'] ? { cookie: headers['cookie'] } : {},
      });
      return response.rawBody;
    } catch {}
  }
  throw new Error(
    'asset discovery failed, loadStaticAsset is required for local files'
  );
};

/** Serves a public `?src=` image with domain checks, immutable caching, and downsize redirects. */
export const optimizePublicImage = async (
  config: PublicOptimizerConfig,
  input: OptimizerInput,
  loadStaticAsset?: StaticAssetLoader
): Promise<OptimizerResult> => {
  const url = parseRequestUrl(input.url);
  if (!url) {
    return badRequest();
  }

  const width = parsePositiveInteger(url.searchParams.get('size'));
  const src = url.searchParams.get('src');
  if (!width || !src) {
    return badRequest();
  }

  const headers = normalizeHeaders(input.headers);
  const source = resolveSourceHost(src, url, headers);
  if (!source) {
    return badRequest();
  }
  if (!isDomainAllowed(source.hostname, config.domains)) {
    return badRequest(
      `Bad request, the domain ${source.hostname} is not allowed`
    );
  }

  const { format, quality } = negotiateFormatAndQuality(
    headers['accept'],
    url.searchParams.get('quality'),
    config.formats,
    config.qualities
  );

  try {
    const cacheKey = `public:${src}`;
    const image = await config.cache.getOrLoad(cacheKey, () =>
      fetchPublicBytes(src, headers, loadStaticAsset, source.port)
    );

    // Public images may also be requested at their exact intrinsic width (the target of a downsize redirect).
    const isAllowedWidth =
      config.sizes.includes(width) || width === image.width;
    if (!isAllowedWidth) {
      return badRequest();
    }

    if (width > image.width) {
      return {
        status: 302,
        body: '',
        headers: {
          Location: buildRedirectLocation(
            url.pathname,
            src,
            image.width,
            url.searchParams.get('quality')
          ),
        },
      };
    }

    const body = await config.cache.encode(
      cacheKey,
      image,
      format,
      width,
      quality
    );
    return {
      status: 200,
      body,
      headers: {
        'Content-Type': `image/${format}`,
        'Cache-Control': PUBLIC_IMAGE_CACHE_CONTROL,
      },
    };
  } catch (error) {
    console.error(error);
    return badRequest();
  }
};
