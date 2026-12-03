import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOptimizer } from 'img-optimizer/server';
import {
  assets,
  BLUE,
  get,
  getAll,
  getEach,
  meta,
  NOISY,
  photoStore,
  RED,
  solidJpeg,
  statuses,
} from './fixtures.mjs';

const TAG = 'W/"v1-webp-640-65"';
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

  // A URL that names the current etag may be kept for a day.
  const versioned = await getEach(optimize, [
    url(5, 640, '&v=v1'),
    url(5, 640, '&v=v0'),
  ]);
  assert.deepEqual(
    versioned.map(r => r.headers['Cache-Control']),
    ['private, max-age=86400', 'private, no-cache']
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

  Object.assign(store, { etag: 'v2', data: RED });
  const replaced = await revalidate(optimize, url(5), TAG);
  assert.deepEqual(
    [replaced.status, replaced.headers.ETag],
    [200, 'W/"v2-webp-640-65"']
  );
  assert.notDeepEqual(replaced.body, first.body);

  store.data = null;
  assert.deepEqual(await get(optimize, url(5)), {
    status: 404,
    body: 'Not found',
    headers: TEXT_HEADERS,
  });
  // Every request asks load, with the etag the cache holds.
  assert.deepEqual(store.etags(), [undefined, 'v1', 'v1', 'v1', 'v1', 'v2']);
});

test("If-None-Match is answered 304 for this variant's tag or `*`, in any list", async () => {
  const store = photoStore();
  const optimize = store.optimizer();
  const tags = [
    'W/"v1-webp-360-65"',
    'W/"v1-avif-640-65"',
    'W/"v0-webp-640-65"',
    `"x", ${TAG}`,
    '"v1-webp-640-65"',
    '*',
    'W/*',
  ];
  await get(optimize, url(5));
  const answers = await Promise.all(
    tags.map(tag => revalidate(optimize, url(5), tag))
  );
  assert.deepEqual(statuses(answers), [200, 200, 200, 304, 304, 304, 200]);

  // An etag holding a comma still matches its own ETag.
  store.etag = 'v1,2';
  const { headers } = await get(optimize, url(5));
  assert.equal(headers.ETag, 'W/"v1,2-webp-640-65"');
  const comma = await revalidate(optimize, url(5), `"x", ${headers.ETag}`);
  assert.equal(comma.status, 304);
});

test('a source still current is served from the cache, and every width is encoded from it', async () => {
  const store = photoStore(NOISY);
  const optimize = store.optimizer();
  const answers = await getEach(optimize, [
    url(5, 360),
    url(5, 640),
    url(5, 360),
  ]);
  assert.deepEqual(statuses(answers), [200, 200, 200]);
  // Only the first read carried data.
  assert.deepEqual(store.etags(), [undefined, 'v1', 'v1']);
  assert.equal(answers[2].body, answers[0].body);
});

test('simultaneous requests share one load', async () => {
  const store = photoStore(NOISY);
  const answers = await getAll(store.optimizer(), [
    url(5, 360),
    url(5, 640),
    url(5, 640),
  ]);
  assert.deepEqual(statuses(answers), [200, 200, 200]);
  assert.equal(store.calls.length, 1);
  assert.equal(answers[1].body, answers[2].body);
});

test('load answers a narrower image at its own width, never redirecting', async () => {
  const narrow = await solidJpeg(500, 300, 'blue');
  const { status, body } = await get(createOptimizer(), url(5), {
    headers: { accept: 'image/avif' },
    load: () => ({ etag: 'v1', data: new Uint8Array(narrow).buffer }),
  });
  const { width, format } = await meta(body);
  assert.deepEqual([status, width, format], [200, 500, 'heif']);
});

test('a width outside sizes, or none, is a bad request that load never sees', async () => {
  const store = photoStore();
  const answers = await getAll(
    store.optimizer(),
    ['size=500', 'size=abc', ''].map(q => `/photos/5/image?${q}`)
  );
  assert.deepEqual(
    answers,
    Array(3).fill({ status: 400, body: 'Bad request', headers: TEXT_HEADERS })
  );
  assert.deepEqual(store.calls, []);
});

test("a listed quality is encoded as asked, any other at the format's own", async () => {
  const optimize = photoStore(NOISY).optimizer({ qualities: [1] });
  const [listed, unlisted, omitted] = await getEach(optimize, [
    url(5, 640, '&quality=1'),
    url(5, 640, '&quality=2'),
    url(5),
  ]);
  assert.deepEqual(
    [listed, unlisted, omitted].map(a => a.headers.ETag),
    ['W/"v1-webp-640-1"', TAG, TAG]
  );
  assert.equal(unlisted.body, omitted.body);
  assert.ok(listed.body.length < omitted.body.length);
});

test('a failing load, an unreadable image, or an etag no header can carry is a 500 and is not kept', async t => {
  t.mock.method(console, 'error', () => {});
  let loads = 0;
  let answer = () => {
    throw new Error('storage timed out');
  };
  const optimize = createOptimizer({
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
  assert.deepEqual(await get(optimize, url(5)), failed);
  answer = () => ({ etag: 'v1\n', data: BLUE });
  assert.deepEqual(await get(optimize, url(5)), failed);
  // An S3 ETag keeps its quotes, which cannot go inside the quoted ETag header.
  answer = () => ({ etag: '"d41d8"', data: BLUE });
  assert.deepEqual(await get(optimize, url(5)), failed);
  // No data for an etag the cache does not hold.
  answer = () => ({ etag: 'v1' });
  assert.deepEqual(await get(optimize, url(5)), failed);
  answer = () => ({ etag: 'v1', data: BLUE });
  assert.equal((await get(optimize, url(5))).status, 200);
  assert.equal(loads, 6);
});

test("a call's load reads its image in place of the optimizer's, and without either the request is public", async () => {
  const store = photoStore();
  const optimize = createOptimizer({ load: () => null });
  assert.equal((await get(optimize, url(5))).status, 404);
  assert.equal((await get(optimize, url(5), { load: store.load })).status, 200);
  assert.deepEqual(await get(createOptimizer(), url(5)), {
    status: 400,
    body: 'Bad request',
    headers: {},
  });
});

test('a public src equal to a private path is cached apart', async () => {
  const optimize = createOptimizer();
  const path = '/photos/5/image';
  const loadStaticAsset = assets(RED);
  const privately = await get(optimize, `${path}?size=640`, {
    load: () => ({ etag: '', data: BLUE }),
  });
  const publicly = await get(optimize, `/img-optimizer?src=${path}&size=640`, {
    loadStaticAsset,
  });
  assert.deepEqual(statuses([privately, publicly]), [200, 200]);
  assert.deepEqual(loadStaticAsset.reads, [path]);
  assert.notDeepEqual(publicly.body, privately.body);
});

test('a path the URL parser rewrites is refused before any read', async () => {
  const store = photoStore();
  const answers = await getEach(store.optimizer(), [
    '/photos/7\\..\\5/image?size=640',
    '/photos/7/../5/image?size=640',
    '/photos/7/../../photos/5/image?size=640',
    url(5),
    `http://app.example.com:3041${url(5)}`,
  ]);
  assert.deepEqual(statuses(answers), [400, 400, 400, 200, 200]);
  assert.deepEqual(store.etags(), [undefined, 'v1']);
});

test('a url that does not parse is a bad request', async () => {
  const store = photoStore();
  const answer = await get(
    store.optimizer(),
    'http://localhost:99999/photos/5/image?size=640'
  );
  assert.deepEqual(answer, {
    status: 400,
    body: 'Bad request',
    headers: TEXT_HEADERS,
  });
  assert.deepEqual(store.calls, []);
});
