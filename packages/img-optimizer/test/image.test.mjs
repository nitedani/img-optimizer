import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createOptimizer } from 'img-optimizer/server';
import { get, imageUrl, meta, solidJpeg } from './fixtures.mjs';

test('an EXIF-rotated photo comes out upright in both formats', async () => {
  const jpeg = await sharp(await solidJpeg(720, 500, 'blue'))
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const optimize = createOptimizer({ loadStaticAsset: () => jpeg });
  for (const [accept, expected] of [
    ['image/avif', 'heif'],
    ['image/webp', 'webp'],
  ]) {
    const req = size =>
      get(optimize, imageUrl('/photo.jpg', size), { headers: { accept } });
    const { status, body } = await req(360);
    const { format, width, height } = await meta(body);
    assert.deepEqual(
      [status, format, width, height],
      [200, expected, 360, 518]
    );
    const wider = await req(640);
    assert.deepEqual(
      [wider.status, wider.headers.Location],
      [302, '/img-optimizer?src=%2Fphoto.jpg&size=500'],
      accept
    );
  }
});
