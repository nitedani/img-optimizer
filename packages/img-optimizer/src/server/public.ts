import { loadBuffer } from './loadBuffer.js';
import { Pipeline } from './pipeline.js';
import { parsePort } from './request.js';
import { Config, OptimizerResult, StaticAssetLoader } from './types.js';

const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const HTTPS_PORT = 443;
// Two leading slashes would send the redirect to another host.
const LEADING_SLASHES = /^\/+/;

const badRequest = (body = 'Bad request'): OptimizerResult => ({
  status: 400,
  body,
  headers: {},
});

/**
 * Answers a `?src=` request: the image of an allowed domain, kept by
 * browsers for good, or a redirect to its own width when narrower.
 */
export const publicOptimizer =
  (config: Config, pipeline: Pipeline) =>
  async (
    url: URL,
    headers: Record<string, string>,
    loadStaticAsset: StaticAssetLoader | undefined
  ): Promise<OptimizerResult> => {
    const { pathname, searchParams: query } = url;
    const src = query.get('src');
    if (!src || !parseInt(query.get('size') ?? '', 10)) {
      return badRequest();
    }
    // A path is the app's own image, on the request's host and port.
    const host = headers['host'] || url.host;
    const splitHost = host?.split(':');
    const portFromHost = splitHost?.length === 2 ? splitHost[1] : undefined;
    const port = parsePort(url.port || portFromHost || process.env.PORT);
    const protocol = port === HTTPS_PORT ? 'https://' : 'http://';
    const { hostname } = new URL(
      src.startsWith('/') ? protocol + host + src : src
    );

    const allowedDomains = config.domains;

    if (allowedDomains !== true) {
      const isAllowed =
        Array.isArray(allowedDomains) &&
        allowedDomains.some(domain => hostname.endsWith(domain));
      if (!isAllowed) {
        return badRequest(`Bad request, the domain ${hostname} is not allowed`);
      }
    }

    try {
      const answer = await pipeline({
        source: JSON.stringify(['public', src]),
        // A public image never changes: its etag is always '', and asked with it there is nothing to read.
        load: async etag =>
          etag === ''
            ? { etag }
            : {
                etag: '',
                data: await loadBuffer({ src, headers, loadStaticAsset, port }),
              },
        redirects: true,
        headers,
        query,
      });
      if (answer.status === 200) {
        return {
          body: answer.body,
          headers: {
            'Content-Type': `image/${answer.format}`,
            'Cache-Control': CACHE_CONTROL,
          },
          status: 200,
        };
      }
      if (answer.status === 302) {
        return {
          status: 302,
          headers: {
            Location:
              `${pathname.replace(LEADING_SLASHES, '/')}` +
              `?src=${encodeURIComponent(src)}` +
              `&size=${answer.width}` +
              (query.get('quality') ? `&quality=${answer.quality}` : ''),
          },
          body: '',
        };
      }
    } catch (error) {
      console.error(error);
    }
    return badRequest();
  };
