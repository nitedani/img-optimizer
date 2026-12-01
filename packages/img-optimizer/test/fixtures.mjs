import sharp from 'sharp';
import { createPrivateOptimizer } from 'img-optimizer/server';

export const noisyJpeg = (width, height, options) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      noise: { type: 'gaussian', mean: 128, sigma: 40 },
    },
  })
    .jpeg(options)
    .toBuffer();

export const solidJpeg = (width, height, background) =>
  sharp({ create: { width, height, channels: 3, background } })
    .jpeg()
    .toBuffer();

export const BLUE = await solidJpeg(1200, 800, 'blue');
export const RED = await solidJpeg(1200, 800, 'red');
export const NOISY = await noisyJpeg(1200, 800);

export const meta = body => sharp(body).metadata();
export const mb = bytes => bytes / 1024 / 1024;
export const imageUrl = (src, size, query = '') =>
  `/img-optimizer?src=${src}&size=${size}${query}`;
export const statuses = answers => answers.map(answer => answer.status);

/** Asks `optimize` for `url` as a browser that accepts webp; `input` holds other headers and loaders. */
export const get = (optimize, url, { headers, ...input } = {}) =>
  optimize({ url, headers: { accept: 'image/webp', ...headers }, ...input });

export const getAll = (optimize, urls, input) =>
  Promise.all(urls.map(url => get(optimize, url, input)));

/** Asks for each url in turn, so every answer is kept or dropped before the next is asked for. */
export const getEach = async (optimize, urls, input) => {
  const answers = [];
  for (const url of urls) answers.push(await get(optimize, url, input));
  return answers;
};

/** A `loadStaticAsset` of `photos` by src, or of one photo for every src, that lists the srcs it read. */
export const assets = photos => {
  const load = src => {
    load.reads.push(src);
    return Buffer.isBuffer(photos) ? photos : photos[src];
  };
  load.reads = [];
  return load;
};

// An S3-like store: `etag` still current answers without bytes.
export const photoStore = (data = BLUE, etag = 'v1') => {
  const store = {
    etag,
    data,
    calls: [],
    etags: () => store.calls.map(([, tag]) => tag),
    optimizer: options =>
      createPrivateOptimizer({ load: store.load, ...options }),
  };
  store.load = async (src, asked) => {
    store.calls.push([src, asked]);
    if (!store.data) return null;
    if (asked === store.etag) return { etag: store.etag };
    const bytes = new Uint8Array(store.data.length + 8);
    bytes.set(store.data, 8);
    return { etag: store.etag, data: bytes.subarray(8) };
  };
  return store;
};
