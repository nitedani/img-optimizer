import { Format, OptimizerInput } from './types.js';

const LOCALHOST = 'http://localhost';
// A request without an Accept header is answered as one that accepts webp.
const DEFAULT_ACCEPT = 'webp';
// Two leading slashes would send a redirect to another host.
const LEADING_SLASHES = /^\/+/;
// The scheme and host of a full url string: what follows is its path as written.
const ORIGIN = /^[a-z][a-z\d+.-]*:\/\/[^/?\\]*/i;
// One entity tag of an If-None-Match list, weak or not; a quoted tag may hold commas.
const ENTITY_TAG = /(?:^|,)\s*(?:W\/)?("[^"]*"|\*)(?=\s*(?:,|$))/g;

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
export const redirectLocation = (url: URL, width: number) => {
  const quality = url.searchParams.get('quality');
  return (
    url.pathname.replace(LEADING_SLASHES, '/') +
    `?src=${encodeURIComponent(url.searchParams.get('src') ?? '')}` +
    `&size=${width}` +
    (quality ? `&quality=${encodeURIComponent(quality)}` : '')
  );
};

/** Whether an If-None-Match header names `tag`, or any tag with `*`. */
export const matchesTag = (ifNoneMatch = '', tag: string) =>
  Array.from(ifNoneMatch.matchAll(ENTITY_TAG), match => match[1]).some(
    held => held === '*' || held === tag
  );
