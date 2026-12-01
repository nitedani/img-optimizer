import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOptimizer } from 'img-optimizer/server';
import { assets, get, getEach, mb, noisyJpeg } from './fixtures.mjs';

const url = (src, size, query = '') =>
  `/img-optimizer?src=${src}&size=${size}${query}`;

const bodyLengths = async (optimize, urls) =>
  (await getEach(optimize, urls)).map(answer => answer.body.length);

test('a redirect counts against cacheSizeMb, so 0 keeps none', async () => {
  const narrow = await noisyJpeg(500, 300);
  for (const [cacheSizeMb, reads] of [
    [0, 2],
    [mb(1024), 1],
  ]) {
    const loadStaticAsset = assets(narrow);
    const optimize = createOptimizer({ cacheSizeMb, loadStaticAsset });
    const answers = await getEach(
      optimize,
      Array(2).fill(url('/narrow.jpg', 640))
    );
    assert.deepEqual(
      answers.map(r => r.status),
      [302, 302]
    );
    assert.equal(loadStaticAsset.reads.length, reads, `${cacheSizeMb} MB`);
  }
});

test('an original is kept in the room left once a new variant evicts others', async () => {
  const sources = {
    '/wide.jpg': await noisyJpeg(1024, 720),
    '/photo.jpg': await noisyJpeg(850, 580),
  };
  const urls = [
    url('/wide.jpg', 1024, '&quality=100'),
    url('/photo.jpg', 360),
    url('/photo.jpg', 640),
  ];
  const [wide, small, medium] = await bodyLengths(
    createOptimizer({ loadStaticAsset: assets(sources) }),
    urls
  );
  // The 360 variant evicts the wide one; the photo then fits beside its two.
  const cacheBytes = wide + small / 2;
  assert.ok(sources['/photo.jpg'].length + small + medium <= cacheBytes);
  const loadStaticAsset = assets(sources);
  await getEach(
    createOptimizer({ cacheSizeMb: mb(cacheBytes), loadStaticAsset }),
    urls
  );
  assert.deepEqual(loadStaticAsset.reads, ['/wide.jpg', '/photo.jpg']);
});

test('a width outside sizes keeps its original for the next width, never over a variant', async () => {
  const photo = await noisyJpeg(1200, 800);
  const loadStaticAsset = assets(photo);
  const answers = await getEach(
    createOptimizer({ loadStaticAsset }),
    [500, 500, 500, 640].map(size => url('/photo.jpg', size))
  );
  assert.deepEqual(
    answers.map(r => r.status),
    [400, 400, 400, 200]
  );
  assert.equal(loadStaticAsset.reads.length, 1);

  const [variant] = await bodyLengths(createOptimizer({ loadStaticAsset }), [
    url('/photo.jpg', 360),
  ]);
  // Room for the 360 variant, but not for the original beside it.
  const tightAssets = assets(photo);
  const tight = createOptimizer({
    cacheSizeMb: mb(photo.length + variant / 2),
    loadStaticAsset: tightAssets,
  });
  const [warm, refused, revisit] = await getEach(
    tight,
    [360, 500, 360].map(size => url('/photo.jpg', size))
  );
  assert.equal(refused.status, 400);
  assert.equal(revisit.body, warm.body);
  assert.equal(tightAssets.reads.length, 2);
});

test('a gallery larger than cacheSizeMb keeps every thumbnail and drops originals', async () => {
  const photos = await Promise.all(
    Array.from({ length: 24 }, () => noisyJpeg(1000, 700))
  );
  const loadStaticAsset = assets(
    Object.fromEntries(photos.map((photo, i) => [`/photo-${i}.jpg`, photo]))
  );
  const optimize = createOptimizer({ cacheSizeMb: 1, loadStaticAsset });
  const thumbnails = photos.map((_, i) => url(`/photo-${i}.jpg`, 360));
  const first = await getEach(optimize, thumbnails);
  const again = await Promise.all(thumbnails.map(url => get(optimize, url)));
  // The same Buffers: no thumbnail was read or encoded again.
  assert.ok(again.every((answer, i) => answer.body === first[i].body));
  assert.equal(loadStaticAsset.reads.length, 24);
  // Of the originals, only the last one read is still held.
  await getEach(optimize, [
    url('/photo-23.jpg', 640),
    url('/photo-0.jpg', 640),
  ]);
  assert.deepEqual(loadStaticAsset.reads.slice(24), ['/photo-0.jpg']);
});

test('a newer original takes the room of an older one', async () => {
  const photo = await noisyJpeg(1200, 800);
  const loadStaticAsset = assets(photo);
  // Room for one original beside the variants, not for two.
  const optimize = createOptimizer({
    cacheSizeMb: mb(photo.length * 1.5),
    loadStaticAsset,
  });
  await getEach(optimize, [
    url('/a.jpg', 360),
    url('/b.jpg', 360),
    url('/a.jpg', 640),
  ]);
  assert.deepEqual(loadStaticAsset.reads, ['/a.jpg', '/b.jpg', '/a.jpg']);
});

test('an original with no room beside cached variants evicts nothing', async () => {
  const sources = {
    '/a.jpg': await noisyJpeg(1150, 780),
    '/b.jpg': await noisyJpeg(1200, 800),
  };
  const urls = [url('/a.jpg', 360), url('/b.jpg', 360), url('/a.jpg', 640)];
  const [a, b] = await bodyLengths(
    createOptimizer({ loadStaticAsset: assets(sources) }),
    urls.slice(0, 2)
  );
  // Room for either original alone, and beside both thumbnails for the smaller one only.
  const cacheBytes = sources['/b.jpg'].length + (a + b) / 2;
  assert.ok(sources['/a.jpg'].length + a + b <= cacheBytes);
  const loadStaticAsset = assets(sources);
  await getEach(
    createOptimizer({ cacheSizeMb: mb(cacheBytes), loadStaticAsset }),
    urls
  );
  assert.deepEqual(loadStaticAsset.reads, ['/a.jpg', '/b.jpg']);
});

test('an encode too big to cache keeps the original it came from', async () => {
  const photo = await noisyJpeg(2000, 1000, { quality: 30 });
  const urls = [
    url('/photo.jpg', 360),
    url('/photo.jpg', 1920, '&quality=100'),
    url('/photo.jpg', 640),
    url('/photo.jpg', 360),
  ];
  const [small, wide, medium] = await bodyLengths(
    createOptimizer({ loadStaticAsset: assets(photo) }),
    urls
  );
  const cacheBytes = photo.length + small + medium + 1024;
  assert.ok(wide > cacheBytes);
  const loadStaticAsset = assets(photo);
  const answers = await getEach(
    createOptimizer({ cacheSizeMb: mb(cacheBytes), loadStaticAsset }),
    urls
  );
  assert.equal(answers[3].body, answers[0].body);
  assert.equal(loadStaticAsset.reads.length, 1);
});
