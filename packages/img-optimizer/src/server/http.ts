import { validateHeaderValue } from 'node:http';
import { Format, OptimizerInput } from './types.js';

const LOCALHOST_ORIGIN = 'http://localhost';
// Only http(s) URLs carry a host+path pair we can safely rebase onto localhost.
const HTTP_PROTOCOL = /^https?:$/;
// Matches the scheme and authority of a full URL so we can compare the raw path before URL normalization.
const URL_ORIGIN = /^[a-z][a-z\d+.-]*:\/\/[^/?\\]*/i;
// Collapsing leading slashes prevents redirects like `//evil.com/...` from becoming protocol-relative URLs.
const LEADING_SLASHES = /^\/+/;
// Matches one entity tag in an If-None-Match header: `*`, or a strong/weak quoted tag (which may contain commas).
const IF_NONE_MATCH_TOKEN =
  /(?:^|,)\s*(?:(?:W\/)?("[^"]*")|(\*))(?=\s*(?:,|$))/g;

/** Normalizes Fetch `Headers` or a plain header map into a lowercase single-value lookup map. */
export const normalizeHeaders = (
  headers?: OptimizerInput['headers']
): Record<string, string> => {
  const result: Record<string, string> = {};
  if (!headers) {
    return result;
  }
  const set = (value: string | string[] | undefined, key: string) => {
    result[key.toLowerCase()] = (Array.isArray(value) ? value[0] : value) || '';
  };
  if (typeof headers.forEach === 'function') {
    headers.forEach(set);
  } else {
    for (const [key, value] of Object.entries(headers)) {
      set(value, key);
    }
  }
  return result;
};

/** Parses a request URL and rebases string URLs onto localhost while keeping port, path, and query. */
export const parseRequestUrl = (rawUrl: string | URL): URL | null => {
  if (rawUrl instanceof URL) {
    return rawUrl;
  }
  try {
    const { protocol, port, pathname, search } = new URL(
      rawUrl,
      LOCALHOST_ORIGIN
    );
    if (!HTTP_PROTOCOL.test(protocol)) {
      return null;
    }
    const portSuffix = port ? `:${port}` : '';
    return new URL(`${LOCALHOST_ORIGIN}${portSuffix}${pathname}${search}`);
  } catch {
    return null;
  }
};

/** Parses a query parameter as a positive integer, returning `null` for anything else. */
export const parsePositiveInteger = (value: string | null): number | null => {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

/** Detects paths rewritten by the URL parser (e.g. `..` or `\`), which could disagree with route matching. */
export const hasRewrittenPath = (
  rawUrl: string | URL,
  parsedPathname: string
): boolean => {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  const rawPath = rawUrl.replace(URL_ORIGIN, '').split('?')[0];
  return rawPath !== parsedPathname;
};

/** Selects the output format from `Accept` and applies `?quality=` only when explicitly allowed. */
export const negotiateFormatAndQuality = (
  acceptHeader: string | undefined,
  requestedQuality: string | null,
  formats: readonly Format[],
  allowedQualities: readonly number[]
): Format => {
  // Requests without an Accept header default to webp for broad browser compatibility.
  const accept = acceptHeader ?? 'webp';
  const matched = formats.find(f => accept.includes(f.format)) ?? formats[0];
  const asked = parsePositiveInteger(requestedQuality);
  const quality =
    asked !== null && allowedQualities.includes(asked)
      ? asked
      : matched.quality;
  return { format: matched.format, quality };
};

/** Checks whether `hostname` matches an allowed domain or any of its subdomains. */
export const isDomainAllowed = (
  hostname: string,
  domains: readonly string[] | true
): boolean =>
  domains === true ||
  domains.some(
    domain => hostname === domain || hostname.endsWith(`.${domain}`)
  );

/** Returns true when `If-None-Match` matches `quotedTag` (weak or strong) or `*`. */
export const matchesIfNoneMatch = (
  header: string | undefined,
  quotedTag: string
): boolean => {
  if (!header) {
    return false;
  }
  for (const [, quoted, wildcard] of header.matchAll(IF_NONE_MATCH_TOKEN)) {
    if (wildcard || quoted === quotedTag) {
      return true;
    }
  }
  return false;
};

/** Validates that `etag` can safely sit inside a quoted HTTP `ETag` header. */
export const assertValidEtag = (etag: string, src: string): void => {
  validateHeaderValue('ETag', etag);
  if (etag.includes('"')) {
    throw new Error(`load returned an etag with a quote for ${src}`);
  }
};

/** Builds a relative downsize redirect URL while keeping the original `src` and optional `quality`. */
export const buildRedirectLocation = (
  pathname: string,
  src: string,
  width: number,
  qualityParam: string | null
): string => {
  const safePath = pathname.replace(LEADING_SLASHES, '/');
  const qualityQuery = qualityParam
    ? `&quality=${encodeURIComponent(qualityParam)}`
    : '';
  return `${safePath}?src=${encodeURIComponent(src)}&size=${width}${qualityQuery}`;
};
