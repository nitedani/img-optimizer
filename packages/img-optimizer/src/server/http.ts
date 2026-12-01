import { Format } from './types.js';

const LOCALHOST = 'http://localhost';
const HTTPS_PORT = 443;
// A request without an Accept header is answered as one that accepts webp.
const DEFAULT_ACCEPT = 'webp';
// Two leading slashes would send the redirect to another host.
const LEADING_SLASHES = /^\/+/;
// The quoted tags of an If-None-Match list, which may hold commas, weak or not.
const ENTITY_TAGS = /(?:^|,)\s*(?:W\/)?("[^"]*")(?=\s*(?:,|$))/g;
// An etag a browser's tag may hold: not empty, no wildcard, no control character.
const SOURCE_ETAG = /^[^*\x00-\x1f\x7f]+$/;

export const parseHeaders = (
  headers: Record<string, string | string[] | undefined> | Headers
): Record<string, string> => {
  const result: Record<string, string> = {};
  const add = (value: string | string[] | undefined, key: string) => {
    const name = key.toLowerCase();
    // Repeated If-None-Match values form one list, as Headers joins them.
    result[name] = Array.isArray(value)
      ? name === 'if-none-match'
        ? value.join(', ')
        : value[0]
      : value || '';
  };
  if (typeof headers.forEach === 'function') {
    headers.forEach(add);
  } else {
    for (const [key, value] of Object.entries(headers)) {
      add(value, key);
    }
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

/** Where the app answers: the Host header's host, on the port of the url, of that header, or `fallbackPort`. */
export const appOrigin = (
  url: URL,
  hostHeader: string | undefined,
  fallbackPort: string | undefined
) => {
  const host = hostHeader || url.host;
  const splitHost = host.split(':');
  const portFromHost = splitHost.length === 2 ? splitHost[1] : undefined;
  const portText = url.port || portFromHost || fallbackPort;
  const port = portText ? parseInt(portText, 10) : undefined;
  const protocol = port === HTTPS_PORT ? 'https://' : 'http://';
  return { origin: protocol + host, port };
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

const entityTags = (ifNoneMatch = '') =>
  Array.from(ifNoneMatch.matchAll(ENTITY_TAGS), match => match[1]);

/** The tag of one variant: its source's etag, then the variant's name. */
export const variantTag = (etag: string, variant: string) =>
  `"${etag}-${variant}"`;

/** Whether the browser's If-None-Match holds `tag`, or is `*`. */
export const browserHas = (ifNoneMatch: string | undefined, tag: string) =>
  ifNoneMatch?.trim() === '*' || entityTags(ifNoneMatch).includes(tag);

/** The source etag in a tag the browser kept of this variant, if any. */
export const browserEtag = (
  ifNoneMatch: string | undefined,
  variant: string
) => {
  const suffix = variantTag('', variant).slice(1);
  return entityTags(ifNoneMatch)
    .filter(tag => tag.endsWith(suffix))
    .map(tag => tag.slice(1, -suffix.length))
    .find(etag => SOURCE_ETAG.test(etag));
};
