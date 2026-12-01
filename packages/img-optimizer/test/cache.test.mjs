import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOptimizer } from 'img-optimizer/server';
import {
  assets,
  getAll,
  getEach,
  imageUrl,
  mb,
  NOISY,
  noisyJpeg,
  statuses,
} from './fixtures.mjs';

const photoUrl = (size, query) => imageUrl('/photo.jpg', size, query);

const run = async (photos, urls, cacheSizeMb) => {
  const loadStaticAsset = assets(photos);
  const optimize = createOptimizer({ cacheSizeMb, loadStaticAsset });
  const answers = await getEach(optimize, urls);
  return { answers, reads: loadStaticAsset.reads, optimize };
};
const measure = async (photos, urls) =>
  (await run(photos, urls)).answers.map(a => a.body.length);

test('a redirect counts against cacheSizeMb, so 0 keeps none', async () => {
  const narrow = await noisyJpeg(500, 300);
  const urls = Array(2).fill(imageUrl('/narrow.jpg', 640));
  for (const [cacheSizeMb, expectedReads] of [
    [0, 2],
    [mb(1024), 1],
  ]) {
    const { answers, reads } = await run(narrow, urls, cacheSizeMb);
    assert.deepEqual(statuses(answers), [302, 302]);
    assert.equal(reads.length, expectedReads, `${cacheSizeMb} MB`);
  }
});

test('an original is kept in the room left once a new variant evicts others', async () => {
  const sources = {
    '/wide.jpg': await noisyJpeg(1024, 720),
    '/photo.jpg': await noisyJpeg(850, 580),
  };
  const urls = [
    imageUrl('/wide.jpg', 1024, '&quality=100'),
    photoUrl(360),
    photoUrl(640),
  ];
  const [wide, small, medium] = await measure(sources, urls);
  // The 360 variant evicts the wide one; the photo then fits beside its two.
  const cacheBytes = wide + small / 2;
  assert.ok(sources['/photo.jpg'].length + small + medium <= cacheBytes);
  const { reads } = await run(sources, urls, mb(cacheBytes));
  assert.deepEqual(reads, ['/wide.jpg', '/photo.jpg']);
});

test('a width outside sizes keeps its original for the next width, never over a variant', async () => {
  const { answers, reads } = await run(
    NOISY,
    [500, 500, 500, 640].map(s => photoUrl(s))
  );
  assert.deepEqual(statuses(answers), [400, 400, 400, 200]);
  assert.equal(reads.length, 1);

  const [variant] = await measure(NOISY, [photoUrl(360)]);
  // Room for the 360 variant, but not for the original beside it.
  const tight = await run(
    NOISY,
    [360, 500, 360].map(s => photoUrl(s)),
    mb(NOISY.length + variant / 2)
  );
  assert.equal(tight.answers[1].status, 400);
  assert.equal(tight.answers[2].body, tight.answers[0].body);
  assert.equal(tight.reads.length, 2);
});

test('a gallery larger than cacheSizeMb keeps every thumbnail and drops originals', async () => {
  const photos = await Promise.all(
    Array.from({ length: 24 }, () => noisyJpeg(1000, 700))
  );
  const sources = Object.fromEntries(
    photos.map((p, i) => [`/photo-${i}.jpg`, p])
  );
  const thumbs = photos.map((_, i) => imageUrl(`/photo-${i}.jpg`, 360));
  const { answers: first, reads, optimize } = await run(sources, thumbs, 1);
  const again = await getAll(optimize, thumbs);
  // The same Buffers: no thumbnail was read or encoded again.
  assert.ok(again.every((a, i) => a.body === first[i].body));
  assert.equal(reads.length, 24);
  // Of the originals, only the last one read is still held.
  await getEach(optimize, [
    imageUrl('/photo-23.jpg', 640),
    imageUrl('/photo-0.jpg', 640),
  ]);
  assert.deepEqual(reads.slice(24), ['/photo-0.jpg']);
});

test('a newer original takes the room of an older one', async () => {
  const urls = [
    imageUrl('/a.jpg', 360),
    imageUrl('/b.jpg', 360),
    imageUrl('/a.jpg', 640),
  ];
  // Room for one original beside the variants, not for two.
  const { reads } = await run(NOISY, urls, mb(NOISY.length * 1.5));
  assert.deepEqual(reads, ['/a.jpg', '/b.jpg', '/a.jpg']);
});

test('an original with no room beside cached variants evicts nothing', async () => {
  const sources = { '/a.jpg': await noisyJpeg(1150, 780), '/b.jpg': NOISY };
  const urls = [
    imageUrl('/a.jpg', 360),
    imageUrl('/b.jpg', 360),
    imageUrl('/a.jpg', 640),
  ];
  const [a, b] = await measure(sources, urls.slice(0, 2));
  // Room for either original alone, and beside both thumbnails for the smaller one only.
  const cacheBytes = sources['/b.jpg'].length + (a + b) / 2;
  assert.ok(sources['/a.jpg'].length + a + b <= cacheBytes);
  const { reads } = await run(sources, urls, mb(cacheBytes));
  assert.deepEqual(reads, ['/a.jpg', '/b.jpg']);
});

test('an encode too big to cache keeps the original it came from', async () => {
  const photo = await noisyJpeg(2000, 1000, { quality: 30 });
  const urls = [
    photoUrl(360),
    photoUrl(1920, '&quality=100'),
    photoUrl(640),
    photoUrl(360),
  ];
  const [small, wide, medium] = await measure(photo, urls);
  const cacheBytes = photo.length + small + medium + 1024;
  assert.ok(wide > cacheBytes);
  const { answers, reads } = await run(photo, urls, mb(cacheBytes));
  assert.equal(answers[3].body, answers[0].body);
  assert.equal(reads.length, 1);
});
