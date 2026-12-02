import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateOptimizer } from 'img-optimizer/server';
import {
  BLUE,
  get,
  getAll,
  getEach,
  mb,
  meta,
  NOISY,
  photoStore,
  RED,
  solidJpeg,
  statuses,
} from './fixtures.mjs';

const TAG = 'W/"v1-webp-640-default"';
const TEXT_HEADERS = {
  'Content-Type': 'text/plain',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};
const url = (id, size = 640, query = '') =>
  `/photos/${id}/image?size=${size}${query}`;
const revalidate = (optimize, target, ifNoneMatch) =>
  get(optimize, target, { headers: { 'if-none-match': ifNoneMatch } });

test('load reads the image at the pathname, and each answer follows what it returns', async () => {
  const store = photoStore();
  const optimize = store.optimizer();

  const first = await get(optimize, url(5, 640, '&src=/other.jpg'));
  assert.equal(first.status, 200);
  assert.deepEqual(first.headers, {
    'Content-Type': 'image/webp',
    ETag: TAG,
    'Cache-Control': 'private, no-cache',
    Vary: 'Accept',
    'X-Content-Type-Options': 'nosniff',
  });
  assert.equal((await meta(first.body)).width, 640);
  const versioned = await getAll(optimize, [
    url(5, 640, '&v=v1'),
    url(5, 640, '&v=v0'),
  ]);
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

  Object.assign(store, { etag: 'v2', data: RED });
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
  const store = photoStore();
  const cold = ifNoneMatch =>
    get(store.optimizer(), url(5), {
      headers: { 'if-none-match': ifNoneMatch },
    });
  const kept = await cold(TAG);
  assert.deepEqual([kept.status, kept.body], [304, null]);
  assert.deepEqual(store.calls, [['/photos/5/image', 'v1']]);

  store.calls = [];
  const tags = [
    'W/"v1-webp-360-default"',
    'W/"v1-avif-640-default"',
    'W/"v1-webp-640-80"',
    'W/"fake-webp-640-default"',
    'W/"*-webp-640-default"',
    'W/"v"1-webp-640-default"',
    '*',
  ];
  const answers = await Promise.all(tags.map(cold));
  assert.deepEqual(
    answers.map(r => `${r.status} ${r.headers.ETag}`),
    [...Array(6).fill(`200 ${TAG}`), `304 ${TAG}`]
  );
  // Only a well-formed tag of this very variant passes its etag on to load.
  assert.deepEqual(store.etags(), [...Array(3), 'fake', ...Array(3)]);

  // An etag holding a comma matches its ETag in a list, warm or cold.
  Object.assign(store, { etag: 'v1,2', calls: [] });
  const warm = store.optimizer();
  const { headers } = await get(warm, url(5));
  assert.equal(headers.ETag, 'W/"v1,2-webp-640-default"');
  const comma = [
    await revalidate(warm, url(5), headers.ETag),
    await cold(`"x", ${headers.ETag}`),
  ];
  assert.deepEqual(statuses(comma), [304, 304]);
  assert.deepEqual(store.etags(), [undefined, 'v1,2', 'v1,2']);

  store.data = null;
  assert.equal((await cold('*')).status, 404);
});

test('a 304 keeps its variant recently used', async () => {
  const store = photoStore(NOISY);
  const variant = (await get(store.optimizer(), url('a'))).body;
  store.calls = [];
  // Room for two variants, and for no original.
  const optimize = store.optimizer({ cacheSizeMb: mb(variant.length * 2.5) });
  await getEach(optimize, [url('a'), url('b')]);
  const revalidated = await revalidate(optimize, url('a'), TAG);
  const [, again] = await getEach(optimize, [url('c'), url('a')]);
  assert.deepEqual([revalidated.status, again.status], [304, 200]);
  const fullReads = store.calls.filter(([, tag]) => !tag).map(([src]) => src);
  assert.deepEqual(
    fullReads,
    ['a', 'b', 'c'].map(id => `/photos/${id}/image`)
  );
});

test('a variant evicted while load checked it is read again', async () => {
  const store = photoStore(NOISY);
  const variant = (await get(store.optimizer(), url(5))).body;
  store.calls = [];
  let release;
  const checking = new Promise(resolve => (release = resolve));
  // Room for one variant, and for no original.
  const optimize = createPrivateOptimizer({
    cacheSizeMb: mb(variant.length * 1.5),
    load: async (src, etag) => {
      if (src === '/photos/6/image') return { etag: 'o', data: NOISY };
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
  Object.assign(store, { etag: 'v2', data: RED });
  const replaced = await get(optimize, url(5));
  assert.equal(replaced.headers.ETag, 'W/"v2-webp-640-default"');
  assert.deepEqual(store.etags(), [undefined, 'v1', undefined, 'v1']);
});

test('a photo is read once for all its widths and formats', async () => {
  const store = photoStore();
  const optimize = store.optimizer();
  const decoded = [];
  for (const [size, accept] of [
    [360, 'image/webp'],
    [640, 'image/webp'],
    [1024, 'image/avif'],
  ]) {
    const { body } = await get(optimize, url(5, size), { headers: { accept } });
    const { width, format } = await meta(body);
    decoded.push(`${width} ${format}`);
  }
  assert.deepEqual(decoded, ['360 webp', '640 webp', '1024 heif']);
  // Asked with the etag of the original the cache holds, load left out the data.
  assert.deepEqual(store.etags(), [undefined, 'v1', 'v1']);
});

test('a width asked for while another encodes shares its read', async () => {
  const store = photoStore(NOISY);
  const optimize = store.optimizer();
  const slow = get(optimize, url(5, 1024), {
    headers: { accept: 'image/avif' },
  });
  // A turn of the event loop later the photo is read and its avif encode is under way.
  await new Promise(setImmediate);
  const answers = await getEach(optimize, [url(5, 360), url(5, 640)]);
  assert.deepEqual(statuses([...answers, await slow]), [200, 200, 200]);
  assert.deepEqual(store.calls, [['/photos/5/image', undefined]]);
});

test('data that comes again under the etag of the held original is not opened', async () => {
  let data = BLUE;
  const optimize = createPrivateOptimizer({
    load: () => ({ etag: 'v1', data }),
  });
  await get(optimize, url(5, 360));
  // Other bytes under the same etag show which image the next width is encoded from.
  data = RED;
  const fromBlue = await get(photoStore().optimizer(), url(5, 640));
  assert.deepEqual((await get(optimize, url(5, 640))).body, fromBlue.body);
});

test('a revalidation for a replaced photo replaces the stale original', async () => {
  const store = photoStore();
  const opts = { headers: { 'if-none-match': 'W/"v2-webp-640-default"' } };
  // The second budget has room for v1's original beside its variant, not for v2's.
  for (const cacheSizeMb of [undefined, mb(BLUE.length * 2)]) {
    Object.assign(store, { etag: 'v1', data: BLUE, calls: [] });
    const optimize = store.optimizer({ cacheSizeMb });
    await get(optimize, url(5, 360));
    Object.assign(store, { etag: 'v2', data: NOISY });
    // As when another server answered this width after the replacement.
    const answers = await getEach(optimize, Array(3).fill(url(5)), opts);
    assert.deepEqual(statuses(answers), [304, 304, 304]);
    assert.deepEqual(store.etags(), [undefined, 'v1', 'v2', 'v2']);
  }
});

test('load answers a narrower image at its own width, never redirecting', async () => {
  const narrow = await solidJpeg(500, 300, 'blue');
  const { status, body } = await get(createPrivateOptimizer(), url(5), {
    headers: { accept: 'image/avif' },
    load: () => ({ etag: 'v1', data: new Uint8Array(narrow).buffer }),
  });
  const { width, format } = await meta(body);
  assert.deepEqual([status, width, format], [200, 500, 'heif']);
});

test('a size or quality load is not configured for is a bad request', async () => {
  const store = photoStore();
  const queries = [
    'size=500',
    'size=abc',
    '',
    'size=640&quality=0',
    'size=640&quality=101',
  ];
  const answers = await getAll(
    store.optimizer(),
    queries.map(q => `/photos/5/image?${q}`)
  );
  assert.deepEqual(
    answers,
    Array(5).fill({ status: 400, body: 'Bad request', headers: TEXT_HEADERS })
  );
  answers[0].headers['Cache-Control'] = 'public';
  const next = await get(store.optimizer(), '/photos/5/image?size=500');
  assert.deepEqual(next.headers, TEXT_HEADERS);
  assert.deepEqual(store.calls, []);
});

test('given sizes and formats replace the defaults', async () => {
  const optimize = photoStore().optimizer({
    sizes: [360, 640],
    formats: [{ format: 'webp', quality: 65 }],
  });
  const answers = await getAll(
    optimize,
    [360, 640, 1024, 3840].map(size => url(5, size)),
    { headers: { accept: 'image/avif' } }
  );
  assert.deepEqual(
    answers.map(a => `${a.status} ${a.headers['Content-Type']}`),
    ['200 image/webp', '200 image/webp', '400 text/plain', '400 text/plain']
  );
});

test('a failing load or encode, or an etag no header can carry, is a 500 and is not kept', async t => {
  t.mock.method(console, 'error', () => {});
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
  const failed = {
    status: 500,
    body: 'Internal server error',
    headers: TEXT_HEADERS,
  };
  assert.deepEqual(await get(optimize, url(5)), failed);
  answer = () => ({ etag: 'v1', data: Buffer.from('not an image') });
  assert.deepEqual(await getAll(optimize, [url(5), url(5)]), [failed, failed]);
  answer = () => ({ etag: 'v1\n', data: BLUE });
  assert.deepEqual(await get(optimize, url(5)), failed);
  answer = () => ({ etag: 'v1', data: BLUE });
  assert.equal((await get(optimize, url(5))).status, 200);
  assert.equal(loads, 4);
});

test("a call's load reads its image in place of the optimizer's, and with neither the request is a 500", async t => {
  const logged = t.mock.method(console, 'error', () => {});
  const store = photoStore();
  const optimize = createPrivateOptimizer({ load: () => null });
  assert.equal((await get(optimize, url(5))).status, 404);
  assert.equal((await get(optimize, url(5), { load: store.load })).status, 200);
  assert.equal((await get(createPrivateOptimizer(), url(5))).status, 500);
  assert.match(
    logged.mock.calls[0].arguments[0].message,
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
    pairs.map(([p, tag]) =>
      revalidate(optimize, `${p}?size=640`, `W/"${tag}-webp-640-default"`)
    )
  );
  assert.deepEqual(statuses(answers), [304, 304]);
  assert.deepEqual(calls, pairs);
});

test('an empty source etag never shares a read with a load that has none', async t => {
  t.mock.method(console, 'error', () => {});
  let failConditional;
  const conditional = new Promise((_, reject) => (failConditional = reject));
  const calls = [];
  const optimize = createPrivateOptimizer({
    // Room for the variant, not its original, so the cold width loads with no etag.
    cacheSizeMb: mb(BLUE.length / 2),
    load: async (src, etag) => {
      calls.push(etag);
      return etag === '' ? conditional : { etag: '', data: BLUE };
    },
  });
  const warm = await get(optimize, url(5, 360));
  const pending = Promise.all([
    revalidate(optimize, url(5, 360), warm.headers.ETag),
    get(optimize, url(5)),
  ]);
  failConditional(new Error('conditional request failed'));
  const [cond, cold] = await pending;
  assert.deepEqual([cond.status, cold.status], [500, 200]);
  assert.deepEqual(calls, [undefined, '', undefined]);
});

test("an unlisted quality is encoded at the format's own, as its default slot says, and a listed one as asked", async () => {
  const store = photoStore(NOISY);
  const [unlisted, omitted] = await getEach(store.optimizer(), [
    url(5, 640, '&quality=1'),
    url(5),
  ]);
  const own = await get(photoStore(NOISY).optimizer(), url(5));
  const listed = await get(
    photoStore(NOISY).optimizer({ qualities: [1] }),
    url(5, 640, '&quality=1')
  );
  // Lengths: a failed deepEqual of the bytes takes longer to diff than the test may run.
  assert.deepEqual(
    [unlisted.body.length, omitted.body.length],
    [own.body.length, own.body.length]
  );
  assert.ok(listed.body.length < own.body.length);
});

test('an ETag names its quality slot, which a cold cache confirms', async () => {
  const store = photoStore();
  const options = { qualities: [60] };
  const answers = await getEach(
    store.optimizer(options),
    [60, 77, 78].map(q => url(5, 640, `&quality=${q}`))
  );
  assert.deepEqual(
    answers.map(a => a.headers.ETag),
    ['W/"v1-webp-640-60"', TAG, TAG]
  );
  const cold = await revalidate(
    store.optimizer(options),
    url(5, 640, '&quality=78'),
    TAG
  );
  assert.equal(cold.status, 304);
});

test('a path the URL parser rewrites is refused before any read', async () => {
  const store = photoStore();
  const answers = await getEach(store.optimizer(), [
    '/photos/7\\..\\5/image?size=640',
    '/photos/7/../5/image?size=640',
    '/photos/7/../../photos/5/image?size=640',
    url(5),
    `http://app.example.com:3041${url(5)}`,
    new URL('http://localhost/photos/7/../5/image?size=640'),
  ]);
  assert.deepEqual(statuses(answers), [400, 400, 400, 200, 200, 200]);
  assert.deepEqual(store.calls, [
    ['/photos/5/image', undefined],
    ['/photos/5/image', 'v1'],
    ['/photos/5/image', 'v1'],
  ]);
});
