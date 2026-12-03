import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOptimizer } from 'img-optimizer/server';
import { assets, getEach, imageUrl, mb, NOISY } from './fixtures.mjs';

const url = (src, size = 360) => imageUrl(`/${src}.jpg`, size);

/** Asks in turn for `urls` from an optimizer of `cacheSizeMb`; lists the srcs read. */
const run = async (urls, cacheSizeMb) => {
  const loadStaticAsset = assets(NOISY);
  const optimize = createOptimizer({ cacheSizeMb, loadStaticAsset });
  const answers = await getEach(optimize, urls);
  assert.ok(answers.every(a => a.status === 200));
  return loadStaticAsset.reads;
};

// Room for one image and its 360px variant, not for two images.
const ONE_IMAGE = mb(NOISY.length * 1.5);

test('cacheSizeMb 0 keeps nothing, so every request reads again', async () => {
  const reads = await run([url('a'), url('a')], 0);
  assert.deepEqual(reads, ['/a.jpg', '/a.jpg']);
});

test('the least recently used image is evicted first', async () => {
  // Room for two images: asking for a again makes b the one c evicts.
  const reads = await run(
    ['a', 'b', 'a', 'c', 'a', 'b'].map(src => url(src)),
    ONE_IMAGE * 2
  );
  assert.deepEqual(reads, ['/a.jpg', '/b.jpg', '/c.jpg', '/b.jpg']);
});

test('an image whose variants outgrow the cache is evicted', async () => {
  // Room for the original and one small variant, not for its widest.
  const reads = await run(
    [url('a'), url('a', 1024), url('a')],
    mb(NOISY.length * 1.2)
  );
  assert.deepEqual(reads, ['/a.jpg', '/a.jpg']);
});
