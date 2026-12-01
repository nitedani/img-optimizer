import { loadBuffer } from './loadBuffer.js';
import { Pipeline } from './pipeline.js';
import { appOrigin, redirectLocation } from './http.js';
import { Config, OptimizerResult, StaticAssetLoader } from './types.js';

const CACHE_CONTROL = 'public, max-age=31536000, immutable';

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
    const query = url.searchParams;
    const src = query.get('src');
    if (!src || !parseInt(query.get('size') ?? '', 10)) {
      return badRequest();
    }
    // A path is the app's own image, on the request's host and port.
    const { origin, port } = appOrigin(url, headers['host'], process.env.PORT);
    const { hostname } = new URL(src.startsWith('/') ? origin + src : src);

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
            Location: redirectLocation(url, answer.width, answer.quality),
          },
          body: '',
        };
      }
    } catch (error) {
      console.error(error);
    }
    return badRequest();
  };
