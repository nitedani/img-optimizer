import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createOptimizer } from 'img-optimizer/server';
import { get, imageUrl, meta, solidJpeg } from './fixtures.mjs';

const rawPixels = body =>
  sharp(body).raw().toBuffer({ resolveWithObject: true });

test('an EXIF-rotated or mirrored photo comes out upright in both formats', async () => {
  const jpeg = await sharp(await solidJpeg(720, 500, 'blue'))
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const quadrants = Buffer.alloc(720 * 500 * 3);
  for (let i = 0; i < quadrants.length; i += 3) {
    quadrants[i + ((i / 3) % 720 < 360 ? 0 : 2)] = 255;
    quadrants[i + 1] = i / 3 < 720 * 250 ? 0 : 255;
  }
  const mirrored = await sharp(quadrants, {
    raw: { width: 720, height: 500, channels: 3 },
  })
    .jpeg()
    .withMetadata({ orientation: 2 })
    .toBuffer();
  const optimize = createOptimizer({
    loadStaticAsset: src => (src === '/photo.jpg' ? jpeg : mirrored),
  });
  for (const [accept, expected] of [
    ['image/avif', 'heif'],
    ['image/webp', 'webp'],
  ]) {
    const req = (src, size) =>
      get(optimize, imageUrl(src, size), { headers: { accept } });
    const { status, body } = await req('/photo.jpg', 360);
    const { format, width, height } = await meta(body);
    assert.deepEqual(
      [status, format, width, height],
      [200, expected, 360, 518]
    );
    const wider = await req('/photo.jpg', 640);
    assert.deepEqual(
      [wider.status, wider.headers.Location],
      [302, '/img-optimizer?src=%2Fphoto.jpg&size=500'],
      accept
    );
    const unmirrored = await req('/mirrored.jpg', 360);
    const { data, info } = await rawPixels(unmirrored.body);
    assert.deepEqual(
      [unmirrored.status, info.width, info.height, info.channels],
      [200, 360, 250, 3]
    );
    const colour = (x, y) =>
      [...data.subarray((y * 360 + x) * 3, (y * 360 + x) * 3 + 3)].map(c =>
        c < 128 ? 0 : 255
      );
    const flipped = [
      [0, 0, 255],
      [255, 0, 0],
      [0, 255, 255],
      [255, 255, 0],
    ];
    assert.deepEqual(
      [colour(90, 62), colour(270, 62), colour(90, 187), colour(270, 187)],
      flipped,
      accept
    );
  }
});

test('a semi-transparent image keeps its colours in both formats', async () => {
  const bg = { r: 48, g: 96, b: 144, alpha: 0.5 };
  const png = await sharp({
    create: { width: 720, height: 500, channels: 4, background: bg },
  })
    .png()
    .toBuffer();
  const optimize = createOptimizer({ loadStaticAsset: () => png });
  for (const accept of ['image/avif', 'image/webp']) {
    const { body } = await get(optimize, imageUrl('/glass.png', 360), {
      headers: { accept },
    });
    const { data, info } = await rawPixels(body);
    assert.deepEqual([info.width, info.height, info.channels], [360, 250, 4]);
    const middle = (125 * 360 + 180) * 4;
    const pixel = [...data.subarray(middle, middle + 4)];
    const expected = [48, 96, 144, 128];
    assert.ok(
      pixel.every((c, i) => Math.abs(c - expected[i]) <= 8),
      `${accept}: ${pixel}`
    );
  }
});
