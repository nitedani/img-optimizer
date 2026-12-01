import { Format, OptimizerInput } from './types.js';

const LOCALHOST = 'http://localhost';
// A request without an Accept header is answered as one that accepts webp.
const DEFAULT_ACCEPT = 'webp';
// Two leading slashes would send the redirect to another host.
const LEADING_SLASHES = /^\/+/;
// The quoted tags of an If-None-Match list, which may hold commas, weak or not.
const ENTITY_TAGS = /(?:^|,)\s*(?:W\/)?("[^"]*")(?=\s*(?:,|$))/g;
// A browser's etag that `load` may be asked with: not empty, and without the `*` wildcard.
const SOURCE_ETAG = /^[^*]+$/;
// What Node accepts in a header value: an ETag outside it makes `res.header` throw.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
// The scheme and host of a full url string: what follows is its path as written.
const ORIGIN = /^[a-z][a-z\d+.-]*:\/\/[^/?\\]*/i;

export const parseHeaders = (headers: OptimizerInput['headers'] = {}) => {
  const result: Record<string, string> = {};
  const add = (value: string | string[] | undefined, key: string) => {
    result[key] = (Array.isArray(value) ? value[0] : value) || '';
  };
  if (typeof headers.forEach === 'function') {
    headers.forEach(add);
  } else {
    Object.entries(headers).forEach(([key, value]) => add(value, key));
  }
  return result;
};

/** The request's path, query and port, on localhost whatever host a string names. */
export const parseUrl = (url: string | URL) => {
  if (url instanceof URL) {
    return url;
  }
  const { port, pathname, search } = new URL(url, LOCALHOST);
  return new URL(LOCALHOST + (port && `:${port}`) + pathname + search);
};

/** A string url's path as written, before the URL parser rewrites `\`, `..` or `//` in it. */
export const writtenPath = (url: string) =>
  url.replace(ORIGIN, '').split('?')[0];

/** Where the app answers: the Host header's host, on the port of the url, of that header, or `fallbackPort`. */
export const appHost = (
  url: URL,
  hostHeader?: string,
  fallbackPort?: string
) => {
  const host = hostHeader || url.host;
  const parts = host.split(':');
  const port = parseInt(
    url.port || (parts.length === 2 ? parts[1] : '') || fallbackPort || '',
    10
  );
  return { host, port: port || undefined };
};

/** The first configured format the browser accepts, else the first configured. */
export const pickFormat = (formats: Format[], accept = DEFAULT_ACCEPT) =>
  formats.find(({ format }) => accept.includes(format)) || formats[0];

/** The request's own URL at another width: same path, `src` and quality. */
export const redirectLocation = (url: URL, width: number, quality: number) =>
  url.pathname.replace(LEADING_SLASHES, '/') +
  `?src=${encodeURIComponent(url.searchParams.get('src') ?? '')}` +
  `&size=${width}` +
  (url.searchParams.get('quality') ? `&quality=${quality}` : '');

/** Whether a header can carry this value as it is. */
export const isHeaderValue = (value: string) => HEADER_VALUE.test(value);

/** The tag of one variant: its source's etag, then the variant's name. */
export const variantTag = (etag: string, variant: string) =>
  `"${etag}-${variant}"`;

/** The quoted tags in an If-None-Match header, or `['*']` for a bare wildcard. */
export const parseEntityTags = (ifNoneMatch = '') =>
  ifNoneMatch.trim() === '*'
    ? ['*']
    : Array.from(ifNoneMatch.matchAll(ENTITY_TAGS), match => match[1]);

/** The source etag in a tag the browser kept of this variant, if any. */
export const browserEtag = (tags: string[], variant: string) => {
  const suffix = `-${variant}"`;
  for (const tag of tags) {
    const etag = tag.endsWith(suffix) ? tag.slice(1, -suffix.length) : '';
    if (SOURCE_ETAG.test(etag)) {
      return etag;
    }
  }
};
