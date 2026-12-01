import { loadBuffer } from './loadBuffer.js';
import { Pipeline } from './pipeline.js';
import { parseRequest } from './request.js';
import { Config, OptimizerResult, StaticAssetLoader } from './types.js';

const CACHE_CONTROL = 'public, max-age=31536000, immutable';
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
    requestUrl: string | URL,
    headers: Record<string, string>,
    loadStaticAsset: StaticAssetLoader | undefined
  ): Promise<OptimizerResult> => {
    const { pathname, port, src, size, url, query } = parseRequest(
      requestUrl,
      headers
    );

    if (!src || !size || !url) {
      return badRequest();
    }

    const allowedDomains = config.domains;

    if (allowedDomains !== true) {
      const isAllowed =
        Array.isArray(allowedDomains) &&
        allowedDomains.some(domain => url.hostname.endsWith(domain));
      if (!isAllowed) {
        return badRequest(
          `Bad request, the domain ${url.hostname} is not allowed`
        );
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
