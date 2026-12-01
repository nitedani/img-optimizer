import { Pipeline } from './pipeline.js';
import { parseUrl } from './request.js';
import { ImageLoader, PrivateOptimizerResult } from './types.js';

const REVALIDATED = 'private, no-cache';
const KEPT_FOR_A_DAY = 'private, max-age=86400';
const NEVER_KEPT = 'private, no-store';
const NO_SNIFF = { 'X-Content-Type-Options': 'nosniff' };

const textAnswer = (status: number, body: string) => ({
  status,
  body,
  headers: {
    'Content-Type': 'text/plain',
    'Cache-Control': NEVER_KEPT,
    ...NO_SNIFF,
  },
});

/**
 * Answers a request the app has already authorized with the image `load`
 * reads at its pathname: private to the browser, revalidated by ETag.
 */
export const privateOptimizer =
  (pipeline: Pipeline) =>
  async (
    url: string | URL,
    headers: Record<string, string>,
    load: ImageLoader
  ): Promise<PrivateOptimizerResult> => {
    const { pathname: src, searchParams } = parseUrl(url);
    const answer = await pipeline({
      source: JSON.stringify(['private', src]),
      load: etag => load(src, etag),
      redirects: false,
      ifNoneMatch: headers['if-none-match'],
      headers,
      query: searchParams,
    });
    if (answer.status === 404) {
      return textAnswer(404, 'Not found');
    }
    if (answer.status !== 200 && answer.status !== 304) {
      return textAnswer(400, 'Bad request');
    }
    const answerHeaders = {
      ETag: `W/${answer.tag}`,
      'Cache-Control':
        searchParams.get('v') === answer.etag ? KEPT_FOR_A_DAY : REVALIDATED,
      Vary: 'Accept',
    };
    return answer.status === 304
      ? { status: 304, body: null, headers: answerHeaders }
      : {
          status: 200,
          body: answer.body,
          headers: {
            ...answerHeaders,
            'Content-Type': `image/${answer.format}`,
            ...NO_SNIFF,
          },
        };
  };
