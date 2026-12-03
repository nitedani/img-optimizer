import got from 'got';
import { OptimizerInput, StaticAssetLoader } from './types.js';

const LOCALHOST = 'http://localhost';
const HTTP = /^https?:$/;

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
  const { protocol, port, pathname, search } = new URL(url, LOCALHOST);
  // Any other scheme has a path that need not start with `/`, which would name another host here.
  if (!HTTP.test(protocol)) {
    throw new TypeError(`Invalid URL: ${url}`);
  }
  return new URL(LOCALHOST + (port && `:${port}`) + pathname + search);
};

/** A public image's bytes: a URL is fetched; a path is read by `loadStaticAsset`, else fetched from the app on `port`. */
export const loadBuffer = async ({
  src,
  headers,
  loadStaticAsset,
  port,
}: {
  src: string;
  headers: Record<string, string>;
  loadStaticAsset?: StaticAssetLoader;
  port?: number;
}) => {
  if (!src.startsWith('/')) {
    return (await got(src)).rawBody;
  }
  if (loadStaticAsset) {
    return loadStaticAsset(src);
  }
  if (port) {
    try {
      const res = await got(`http://localhost:${port}${src}`, {
        headers: headers.cookie ? { cookie: headers.cookie } : {},
      });
      return res.rawBody;
    } catch {}
  }
  throw new Error(
    'asset discovery failed, loadStaticAsset is required for local files'
  );
};
