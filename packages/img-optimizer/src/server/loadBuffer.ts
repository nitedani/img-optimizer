import got from 'got';
import { StaticAssetLoader } from './types.js';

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
    return (await got(src)).rawBody;
  }
  if (loadStaticAsset) {
    return loadStaticAsset(src);
  }
  if (port) {
    const cookie = headers?.cookie;
    try {
      const res = await got(`http://localhost:${port}${src}`, {
        headers: cookie ? { cookie } : {},
      });
      return res.rawBody;
    } catch (error) {}
  }
  throw new Error(
    'asset discovery failed, loadStaticAsset is required for local files'
  );
};
