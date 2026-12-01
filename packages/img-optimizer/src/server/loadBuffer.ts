import { StaticAssetLoader } from './types.js';

/** The body of a GET, refused unless it answers 2xx. */
const fetchBytes = async (url: string, init?: RequestInit) => {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
};

/** A public image's bytes: a URL is fetched; a path is read by `loadStaticAsset`, else fetched from the app on `port`. */
export const loadBuffer = async ({
  src,
  headers,
  loadStaticAsset,
  port,
}: {
  src: string;
  headers?: Record<string, string>;
  loadStaticAsset?: StaticAssetLoader;
  port?: number;
}) => {
  if (!src.startsWith('/')) {
    return fetchBytes(src);
  }
  if (loadStaticAsset) {
    return loadStaticAsset(src);
  }
  if (port) {
    try {
      return await fetchBytes(`http://localhost:${port}${src}`, {
        headers: headers?.cookie ? { cookie: headers.cookie } : {},
      });
    } catch {}
  }
  throw new Error(
    'asset discovery failed, loadStaticAsset is required for local files'
  );
};
