import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createPrivateOptimizer } from 'img-optimizer/server';
import {
  get,
  getEach,
  mb,
  noisyJpeg,
  solidJpeg,
  photoStore,
} from './fixtures.mjs';

const TAG = 'W/"v1-webp-640-default"';
const TEXT_HEADERS = {
  'Content-Type': 'text/plain',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};

const url = (id, size = 640) => `/photos/${id}/image?size=${size}`;

const revalidate = (optimize, url, ifNoneMatch) =>
  get(optimize, url, { headers: { 'if-none-match': ifNoneMatch } });

test('load reads the image at the pathname, and each answer follows what it returns', async () => {
  const store = await photoStore();
  const optimize = createPrivateOptimizer({ load: store.load });

  const first = await get(optimize, url(5) + '&src=/other.jpg');
  assert.equal(first.status, 200);
  assert.deepEqual(first.headers, {
    'Content-Type': 'image/webp',
    ETag: TAG,
    'Cache-Control': 'private, no-cache',
    Vary: 'Accept',
    'X-Content-Type-Options': 'nosniff',
  });
  assert.equal((await sharp(first.body).metadata()).width, 640);
  const versioned = await Promise.all(
    ['v1', 'v0'].map(v => get(optimize, url(5) + `&v=${v}`))
  );
  assert.deepEqual(
    versioned.map(r => `${r.status} ${r.headers['Cache-Control']}`),
    ['200 private, max-age=86400', '200 private, no-cache']
  );

  const notModified = await revalidate(optimize, url(5), TAG);
  assert.deepEqual(notModified, {
    status: 304,
    body: null,
    headers: {
      ETag: TAG,
      'Cache-Control': 'private, no-cache',
      Vary: 'Accept',
    },
  });
  assert.equal(new Response(notModified.body, notModified).status, 304);

  Object.assign(store, { etag: 'v2', data: await solidJpeg(1200, 800, 'red') });
  const replaced = await revalidate(optimize, url(5), TAG);
  assert.deepEqual(
    [replaced.status, replaced.headers.ETag],
    [200, 'W/"v2-webp-640-default"']
  );
  assert.notDeepEqual(replaced.body, first.body);

  store.data = null;
  assert.deepEqual(await get(optimize, url(5)), {
    status: 404,
    body: 'Not found',
    headers: TEXT_HEADERS,
  });
  assert.deepEqual(
    store.calls,
    [undefined, 'v1', 'v1', 'v1', 'v2'].map(etag => ['/photos/5/image', etag])
  );
});

test('a tag the browser kept is answered 304 without the image, even on a cold cache', async () => {
  const store = await photoStore();
  const cold = ifNoneMatch =>
    get(createPrivateOptimizer({ load: store.load }), url(5), {
      headers: { Accept: 'image/webp', 'If-None-Match': ifNoneMatch },
    });
  const kept = await cold(TAG);
  assert.deepEqual([kept.status, kept.body], [304, null]);
  assert.deepEqual(store.calls, [['/photos/5/image', 'v1']]);

  store.calls = [];
  const answers = await Promise.all(
    [
      'W/"v1-webp-360-default"',
      'W/"v1-avif-640-default"',
      'W/"v1-webp-640-80"',
      'W/"fake-webp-640-default"',
      'W/"*-webp-640-default"',
      'W/"v"1-webp-640-default"',
      '*',
    ].map(cold)
  );
  assert.deepEqual(
    answers.map(r => `${r.status} ${r.headers.ETag}`),
    [...Array(6).fill(`200 ${TAG}`), `304 ${TAG}`]
  );
  // Only a well-formed tag of this very variant passes its etag on to load.
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, undefined, undefined, 'fake', undefined, undefined, undefined]
  );
  store.data = null;
  assert.equal((await cold('*')).status, 404);
});

test('an etag holding a comma matches its ETag, warm or cold', async () => {
  const store = await photoStore();
  store.etag = 'v1,2';
  const warm = createPrivateOptimizer({ load: store.load });
  const { headers } = await get(warm, url(5));
  assert.equal(headers.ETag, 'W/"v1,2-webp-640-default"');
  const answers = [
    await revalidate(warm, url(5), headers.ETag),
    await revalidate(
      createPrivateOptimizer({ load: store.load }),
      url(5),
      `"x", ${headers.ETag}`
    ),
  ];
  assert.deepEqual(
    answers.map(r => r.status),
    [304, 304]
  );
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, 'v1,2', 'v1,2']
  );
});

test('a 304 keeps its variant recently used', async () => {
  const data = await noisyJpeg(1200, 800);
  const fullReads = [];
  const load = (src, etag) => {
    if (etag === 'v1') return { etag };
    fullReads.push(src);
    return { etag: 'v1', data };
  };
  const variant = (await get(createPrivateOptimizer({ load }), url('a'))).body;
  fullReads.length = 0;
  // Room for two variants, and for no original.
  const optimize = createPrivateOptimizer({
    cacheSizeMb: mb(variant.length * 2.5),
    load,
  });
  await getEach(optimize, [url('a'), url('b')]);
  const revalidated = await revalidate(optimize, url('a'), TAG);
  const [, again] = await getEach(optimize, [url('c'), url('a')]);
  assert.deepEqual([revalidated.status, again.status], [304, 200]);
  assert.deepEqual(fullReads, [
    '/photos/a/image',
    '/photos/b/image',
    '/photos/c/image',
  ]);
});

test('a variant evicted while load checked it is read again', async () => {
  const store = await photoStore();
  store.data = await noisyJpeg(1200, 800);
  const other = await noisyJpeg(1200, 800);
  const variant = (
    await get(createPrivateOptimizer({ load: store.load }), url(5))
  ).body;
  store.calls = [];
  let release;
  const checking = new Promise(resolve => (release = resolve));
  // Room for one variant, and for no original.
  const optimize = createPrivateOptimizer({
    cacheSizeMb: mb(variant.length * 1.5),
    load: async (src, etag) => {
      if (src === '/photos/6/image') return { etag: 'o', data: other };
      if (etag) await checking;
      return store.load(src, etag);
    },
  });
  const first = await get(optimize, url(5));
  const again = get(optimize, url(5));
  await get(optimize, url(6));
  release();
  const answer = await again;
  assert.deepEqual([answer.status, answer.body], [200, first.body]);
  Object.assign(store, { etag: 'v2', data: other });
  const replaced = await get(optimize, url(5));
  assert.equal(replaced.headers.ETag, 'W/"v2-webp-640-default"');
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, 'v1', undefined, 'v1']
  );
});

test('a photo is read once for all its widths and formats', async () => {
  const store = await photoStore();
  const optimize = createPrivateOptimizer({ load: store.load });
  const decoded = [];
  for (const [size, accept] of [
    [360, 'image/webp'],
    [640, 'image/webp'],
    [1024, 'image/avif'],
  ]) {
    const { body } = await get(optimize, url(5, size), { headers: { accept } });
    const { width, format } = await sharp(body).metadata();
    decoded.push(`${width} ${format}`);
  }
  assert.deepEqual(decoded, ['360 webp', '640 webp', '1024 heif']);
  // Asked with the etag of the original the cache holds, load left out the data.
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, 'v1', 'v1']
  );
});

test('a width asked for while another encodes shares its read', async () => {
  const store = await photoStore();
  store.data = await noisyJpeg(1200, 800);
  const optimize = createPrivateOptimizer({ load: store.load });
  const slow = get(optimize, url(5, 1024), {
    headers: { accept: 'image/avif' },
  });
  // A turn of the event loop later the photo is read and its avif encode is under way.
  await new Promise(setImmediate);
  const answers = await getEach(optimize, [url(5, 360), url(5, 640)]);
  assert.deepEqual(
    [...answers, await slow].map(r => r.status),
    [200, 200, 200]
  );
  assert.deepEqual(store.calls, [['/photos/5/image', undefined]]);
});

test('data that comes again under the etag of the held original is not opened', async () => {
  const blue = await solidJpeg(1200, 800, 'blue');
  let data = blue;
  const optimize = createPrivateOptimizer({
    load: () => ({ etag: 'v1', data }),
  });
  await get(optimize, url(5, 360));
  // Other bytes under the same etag show which image the next width is encoded from.
  data = await solidJpeg(1200, 800, 'red');
  const { body } = await get(optimize, url(5, 640));
  const fromBlue = await get(
    createPrivateOptimizer({ load: () => ({ etag: 'v1', data: blue }) }),
    url(5, 640)
  );
  assert.deepEqual(body, fromBlue.body);
});

test('a revalidation for a replaced photo replaces the stale original', async () => {
  const store = await photoStore();
  const v1 = store.data;
  const v2 = await noisyJpeg(1200, 800);
  // The second budget has room for v1's original beside its variant, not for v2's.
  for (const cacheSizeMb of [undefined, mb(v1.length * 2)]) {
    Object.assign(store, { etag: 'v1', data: v1, calls: [] });
    const optimize = createPrivateOptimizer({ cacheSizeMb, load: store.load });
    await get(optimize, url(5, 360));
    Object.assign(store, { etag: 'v2', data: v2 });
    // As when another server answered this width after the replacement.
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const tag = 'W/"v2-webp-640-default"';
      statuses.push((await revalidate(optimize, url(5), tag)).status);
    }
    assert.deepEqual(statuses, [304, 304, 304]);
    assert.deepEqual(
      store.calls.map(([, etag]) => etag),
      [undefined, 'v1', 'v2', 'v2']
    );
  }
});

test('load answers a narrower image at its own width, never redirecting', async () => {
  const narrow = await solidJpeg(500, 300, 'blue');
  const { status, body } = await get(createPrivateOptimizer(), url(5), {
    headers: { accept: 'image/avif' },
    load: () => ({ etag: 'v1', data: new Uint8Array(narrow).buffer }),
  });
  assert.equal(status, 200);
  const { width, format } = await sharp(body).metadata();
  assert.deepEqual([width, format], [500, 'heif']);
});

test('a size or quality load is not configured for is a bad request', async () => {
  const store = await photoStore();
  const optimize = createPrivateOptimizer({ load: store.load });
  const answers = await Promise.all(
    [
      'size=500',
      'size=abc',
      '',
      'size=640&quality=0',
      'size=640&quality=101',
    ].map(query => get(optimize, `/photos/5/image?${query}`))
  );
  assert.deepEqual(
    answers,
    Array(5).fill({ status: 400, body: 'Bad request', headers: TEXT_HEADERS })
  );
  assert.deepEqual(store.calls, []);
});

test('a failing load or encode rejects and is not kept', async () => {
  const jpeg = await solidJpeg(1200, 800, 'blue');
  let loads = 0;
  let answer = () => {
    throw new Error('storage timed out');
  };
  const optimize = createPrivateOptimizer({
    load: () => {
      loads++;
      return answer();
    },
  });
  await assert.rejects(get(optimize, url(5)), /storage timed out/);
  answer = () => ({ etag: 'v1', data: Buffer.from('not an image') });
  await Promise.all([0, 1].map(() => assert.rejects(get(optimize, url(5)))));
  answer = () => ({ etag: 'v1', data: jpeg });
  assert.equal((await get(optimize, url(5))).status, 200);
  assert.equal(loads, 3);
});

test("a call's load reads its image in place of the optimizer's, and with neither the request rejects", async () => {
  const store = await photoStore();
  const optimize = createPrivateOptimizer({ load: () => null });
  assert.equal((await get(optimize, url(5))).status, 404);
  assert.equal((await get(optimize, url(5), { load: store.load })).status, 200);
  await assert.rejects(
    get(createPrivateOptimizer(), url(5)),
    /createPrivateOptimizer needs a `load`/
  );
});

test('a colon in the path or etag never shares a read with another pair', async () => {
  const calls = [];
  const optimize = createPrivateOptimizer({
    load: async (src, etag) => {
      calls.push([src, etag]);
      return { etag };
    },
  });
  const pairs = [
    ['/a:b', 'c'],
    ['/a', 'b:c'],
  ];
  const answers = await Promise.all(
    pairs.map(([path, etag]) =>
      revalidate(optimize, `${path}?size=640`, `W/"${etag}-webp-640-default"`)
    )
  );
  assert.deepEqual(
    answers.map(r => r.status),
    [304, 304]
  );
  assert.deepEqual(calls, pairs);
});

test('an empty source etag never shares a read with a load that has none', async () => {
  const data = await solidJpeg(1200, 800, 'blue');
  let failConditional;
  const conditional = new Promise((_, reject) => (failConditional = reject));
  const calls = [];
  const optimize = createPrivateOptimizer({
    // Room for the variant, not its original, so the cold width loads with no etag.
    cacheSizeMb: mb(data.length / 2),
    load: async (src, etag) => {
      calls.push(etag);
      return etag === '' ? conditional : { etag: '', data };
    },
  });
  const warm = await get(optimize, url(5, 360));
  const answers = Promise.allSettled([
    revalidate(optimize, url(5, 360), warm.headers.ETag),
    get(optimize, url(5)),
  ]);
  failConditional(new Error('conditional request failed'));
  const [conditionalAnswer, coldAnswer] = await answers;
  assert.equal(conditionalAnswer.status, 'rejected');
  assert.equal(coldAnswer.value?.status, 200);
  assert.deepEqual(calls, [undefined, '', undefined]);
});

test('an ETag names its quality slot, which a cold cache confirms', async () => {
  const store = await photoStore();
  const options = { load: store.load, qualities: [60] };
  const optimize = createPrivateOptimizer(options);
  const [listed, unlisted, alsoUnlisted] = (
    await getEach(
      optimize,
      [60, 77, 78].map(quality => url(5) + `&quality=${quality}`)
    )
  ).map(answer => answer.headers.ETag);
  assert.deepEqual(
    [listed, unlisted, alsoUnlisted],
    ['W/"v1-webp-640-60"', TAG, TAG]
  );
  const cold = await revalidate(
    createPrivateOptimizer(options),
    url(5) + '&quality=78',
    alsoUnlisted
  );
  assert.equal(cold.status, 304);
});
