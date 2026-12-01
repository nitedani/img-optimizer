const LOCALHOST = 'http://localhost';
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

export const parsePort = (port: string | number | undefined) =>
  typeof port === 'string' ? parseInt(port, 10) : port;

/** The request's path, query and port, on localhost whatever host a string names. */
export const parseUrl = (url: string | URL) => {
  if (url instanceof URL) {
    return url;
  }
  const { port, pathname, search } = new URL(url, LOCALHOST);
  return new URL(LOCALHOST + (port && `:${port}`) + pathname + search);
};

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
