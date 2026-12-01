import sharp from 'sharp';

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

/** A byte count as a `cacheSizeMb`. */
export const mb = bytes => bytes / 1024 / 1024;

/** Asks `optimize` for `url` as a browser that accepts webp; `input` holds other headers and loaders. */
export const get = (optimize, url, { headers, ...input } = {}) =>
  optimize({ url, headers: { accept: 'image/webp', ...headers }, ...input });

/** Asks for each url in turn, so every answer is kept or dropped before the next is asked for. */
export const getEach = async (optimize, urls) => {
  const answers = [];
  for (const url of urls) {
    answers.push(await get(optimize, url));
  }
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
export const photoStore = async () => {
  const store = {
    etag: 'v1',
    data: await solidJpeg(1200, 800, 'blue'),
    calls: [],
  };
  store.load = async (src, etag) => {
    store.calls.push([src, etag]);
    if (!store.data) return null;
    if (etag === store.etag) return { etag: store.etag };
    const bytes = new Uint8Array(store.data.length + 8);
    bytes.set(store.data, 8);
    return { etag: store.etag, data: bytes.subarray(8) };
  };
  return store;
};
