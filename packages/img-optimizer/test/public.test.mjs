import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOptimizer } from 'img-optimizer/server';
import { assets, get, noisyJpeg, solidJpeg } from './fixtures.mjs';

const url = (size, query = '') =>
  `/img-optimizer?src=/photo.jpg&size=${size}${query}`;

test('a public image is answered in the format the browser accepts, to be kept for a year, never with a 304', async () => {
  const fromOptions = assets(await solidJpeg(720, 500, 'red'));
  const loadStaticAsset = assets(await solidJpeg(720, 500, 'blue'));
  const optimize = createOptimizer({ loadStaticAsset: fromOptions });
  const answers = await Promise.all(
    ['', '*'].map(ifNoneMatch =>
      get(optimize, url(360), {
        headers: { 'if-none-match': ifNoneMatch },
        loadStaticAsset,
      })
    )
  );
  // A public image has no ETag, so not even `*` is answered 304.
  assert.deepEqual(
    answers.map(({ status, headers }) => ({ status, headers })),
    Array(2).fill({
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    })
  );
  // The request's own loader reads, in place of the optimizer's.
  assert.deepEqual(
    [fromOptions.reads, loadStaticAsset.reads],
    [[], ['/photo.jpg']]
  );

  const formats = await Promise.all(
    [
      undefined,
      { accept: 'image/avif,image/webp' },
      { accept: 'image/png' },
    ].map(
      async headers =>
        (
          await optimize({ url: url(360), headers })
        ).headers['Content-Type']
    )
  );
  // No Accept header counts as webp; a browser that names neither format gets the first.
  assert.deepEqual(formats, ['image/webp', 'image/avif', 'image/avif']);
});

test('a request without src or size, or for a domain not allowed, is a bad request', async () => {
  const loadStaticAsset = assets({});
  const optimize = createOptimizer({
    domains: ['example.com'],
    loadStaticAsset,
  });
  const answers = await Promise.all(
    [
      'size=640',
      'src=/photo.jpg',
      'src=https://evil.invalid/photo.jpg',
      'src=https://evil.invalid/photo.jpg&size=640',
    ].map(query => get(optimize, `/img-optimizer?${query}`))
  );
  const badRequest = { status: 400, body: 'Bad request', headers: {} };
  assert.deepEqual(answers, [
    badRequest,
    badRequest,
    badRequest,
    {
      ...badRequest,
      body: 'Bad request, the domain evil.invalid is not allowed',
    },
  ]);
  assert.deepEqual(loadStaticAsset.reads, []);
});

test("a wider request redirects to the image's width, keeping its path, src and quality", async () => {
  const optimize = createOptimizer({
    loadStaticAsset: assets(await solidJpeg(1200, 800, 'blue')),
  });
  const query = '?src=/photo.jpg&size=1600';
  const requests = [
    ['/photos/a' + query, '/photos/a'],
    ['/img-optimizer' + query, '/img-optimizer'],
    ['/gallery/img-optimizer' + query, '/gallery/img-optimizer'],
    ['http://localhost:3041/gallery/photo' + query, '/gallery/photo'],
    ['http://app.example.com:3041/gallery/photo' + query, '/gallery/photo'],
    [
      new URL('/gallery/img-optimizer' + query, 'http://localhost'),
      '/gallery/img-optimizer',
    ],
    [
      'http://localhost//evil.com/img-optimizer' + query,
      '/evil.com/img-optimizer',
    ],
  ];
  const answers = await Promise.all(
    requests.map(([url]) => get(optimize, url))
  );
  assert.deepEqual(
    answers.map(({ status, headers }) => `${status} ${headers.Location}`),
    requests.map(([, path]) => `302 ${path}?src=%2Fphoto.jpg&size=1200`)
  );

  // The second is answered from the first's cached redirect, with its own quality.
  const src = encodeURIComponent('/photos/6?v=1&w=2');
  const locations = [];
  for (const quality of [30, 70]) {
    const { headers } = await get(
      optimize,
      `/photos/6/image?src=${src}&size=1600&quality=${quality}`
    );
    locations.push(headers.Location);
  }
  assert.deepEqual(locations, [
    `/photos/6/image?src=${src}&size=1200&quality=30`,
    `/photos/6/image?src=${src}&size=1200&quality=70`,
  ]);
});

test('a failed load is answered 400 and not kept, so the next request loads again', async t => {
  t.mock.method(console, 'error', () => {});
  const photo = await solidJpeg(720, 500, 'blue');
  let loads = 0;
  let failing = true;
  const optimize = createOptimizer({
    loadStaticAsset: async () => {
      loads++;
      if (failing) throw new Error('storage timed out');
      return photo;
    },
  });
  const failed = await Promise.all(
    [360, 640].map(size => get(optimize, url(size)))
  );
  assert.deepEqual(
    failed.map(r => r.status),
    [400, 400]
  );
  assert.equal(loads, 1);
  failing = false;
  assert.equal((await get(optimize, url(360))).status, 200);
  assert.equal(loads, 2);
});

test('simultaneous requests share one read, and one encode per variant', async () => {
  const loadStaticAsset = assets(await noisyJpeg(1200, 800));
  const optimize = createOptimizer({ loadStaticAsset });
  const [small, sameSmall, alsoSmall, wide, sameWide] = await Promise.all(
    [360, 360, 360, 640, 640].map(size => get(optimize, url(size)))
  );
  assert.deepEqual(loadStaticAsset.reads, ['/photo.jpg']);
  // One encode gives all its requests the same Buffer.
  assert.equal(sameSmall.body, small.body);
  assert.equal(alsoSmall.body, small.body);
  assert.equal(sameWide.body, wide.body);
  assert.notDeepEqual(wide.body, small.body);
});

test('unlisted and omitted qualities share one cached copy, listed ones get their own', async () => {
  const loadStaticAsset = assets(await noisyJpeg(1200, 800));
  const unlisted = createOptimizer({ loadStaticAsset });
  const eighty = await get(unlisted, url(640, '&quality=80'));
  const sweep = await Promise.all(
    [
      '',
      '&quality=',
      ...Array.from({ length: 100 }, (_, i) => `&quality=${i + 1}`),
    ].map(query => get(unlisted, url(640, query)))
  );
  // Encoded once, at the first quality asked for.
  assert.ok(sweep.every(answer => answer.body === eighty.body));
  const invalid = await Promise.all(
    [0, 101, 'abc'].map(quality =>
      get(unlisted, url(640, `&quality=${quality}`))
    )
  );
  assert.deepEqual(
    invalid.map(r => r.status),
    [400, 400, 400]
  );

  const listed = createOptimizer({ qualities: [60, 80], loadStaticAsset });
  const seventy = await get(listed, url(640, '&quality=70'));
  const [sixty, listedEighty, omitted] = await Promise.all(
    ['&quality=60', '&quality=80', ''].map(query =>
      get(listed, url(640, query))
    )
  );
  assert.equal(omitted.body, seventy.body);
  assert.deepEqual(listedEighty.body, eighty.body);
  assert.notDeepEqual(sixty.body, seventy.body);

  // An omitted quality is the format's own, which is listed here.
  const ownListed = createOptimizer({ qualities: [65], loadStaticAsset });
  const other = await get(ownListed, url(640, '&quality=70'));
  const own = await get(ownListed, url(640));
  const sixtyFive = await get(ownListed, url(640, '&quality=65'));
  assert.equal(own.body, sixtyFive.body);
  assert.notDeepEqual(own.body, other.body);
});
