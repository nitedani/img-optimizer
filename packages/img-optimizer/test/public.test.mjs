import { test } from 'node:test';
import http from 'node:http';
import sharp from 'sharp';
import assert from 'node:assert/strict';
import { createOptimizer } from 'img-optimizer/server';
import {
  assets,
  BLUE,
  get,
  getAll,
  getEach,
  imageUrl,
  NOISY,
  RED,
  statuses,
} from './fixtures.mjs';

const url = (size, query = '') => imageUrl('/photo.jpg', size, query);

test('a public image is answered in the format the browser accepts, to be kept for a year, never with a 304', async () => {
  const fromOptions = assets(RED);
  const loadStaticAsset = assets(BLUE);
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
  const ok = {
    status: 200,
    headers: {
      'Content-Type': 'image/webp',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  };
  assert.deepEqual(
    answers.map(({ status, headers }) => ({ status, headers })),
    [ok, ok]
  );
  // The request's own loader reads, in place of the optimizer's.
  assert.deepEqual(fromOptions.reads, []);
  assert.deepEqual(loadStaticAsset.reads, ['/photo.jpg']);

  const accepts = [
    undefined,
    new Headers({ accept: 'image/avif,image/webp' }),
    { accept: 'image/png' },
  ];
  const formats = await Promise.all(
    accepts.map(
      async h =>
        (
          await optimize({ url: url(360), headers: h })
        ).headers['Content-Type']
    )
  );
  // No Accept header counts as webp; a browser that names neither format gets the first.
  assert.deepEqual(formats, ['image/webp', 'image/avif', 'image/avif']);
});

test('given sizes, formats and domains replace the defaults', async () => {
  const optimize = createOptimizer({
    sizes: [360, 640],
    formats: [{ format: 'webp', quality: 65 }],
    domains: ['example.com'],
    loadStaticAsset: assets(BLUE),
  });
  const answers = await getAll(optimize, [url(640), url(1024), url(3840)], {
    headers: { accept: 'image/avif', host: 'app.example.com' },
  });
  assert.deepEqual(
    answers.map(a => `${a.status} ${a.headers['Content-Type']}`),
    ['200 image/webp', '400 undefined', '400 undefined']
  );
  const local = await get(optimize, url(640));
  assert.equal(local.body, 'Bad request, the domain localhost is not allowed');
});

test('a request without src or size, with a url or src that is no URL, or for a domain not allowed, is a bad request', async t => {
  t.mock.method(console, 'error', () => {});
  const loadStaticAsset = assets({});
  const optimize = createOptimizer({
    domains: ['example.com'],
    loadStaticAsset,
  });
  const queries = [
    'size=640',
    'src=/photo.jpg',
    'src=https://evil.invalid/photo.jpg',
    'src=https://evil.invalid/photo.jpg&size=640',
    'src=foo&size=640',
  ];
  const answers = await getAll(
    optimize,
    queries.map(q => `/img-optimizer?${q}`)
  );
  const bad = { status: 400, body: 'Bad request', headers: {} };
  const denied = {
    ...bad,
    body: 'Bad request, the domain evil.invalid is not allowed',
  };
  assert.deepEqual(answers, [bad, bad, bad, denied, bad]);
  const badPort =
    'http://localhost:99999/img-optimizer?src=/photo.jpg&size=640';
  assert.deepEqual(await get(optimize, badPort), bad);
  assert.deepEqual(loadStaticAsset.reads, []);
});

test("a wider request redirects to the image's width, keeping its path, src and quality", async () => {
  const optimize = createOptimizer({ loadStaticAsset: assets(BLUE) });
  const q = '?src=/photo.jpg&size=1600';
  const requests = [
    ['/img-optimizer' + q, '/img-optimizer'],
    ['/gallery/img-optimizer' + q, '/gallery/img-optimizer'],
    ['http://app.example.com:3041/gallery/photo' + q, '/gallery/photo'],
    [
      new URL('/gallery/img-optimizer' + q, 'http://localhost'),
      '/gallery/img-optimizer',
    ],
    ['http://localhost//evil.com/img-optimizer' + q, '/evil.com/img-optimizer'],
  ];
  const answers = await getAll(
    optimize,
    requests.map(([r]) => r)
  );
  assert.deepEqual(
    answers.map(({ status, headers }) => `${status} ${headers.Location}`),
    requests.map(([, path]) => `302 ${path}?src=%2Fphoto.jpg&size=1200`)
  );

  const withQuality = await get(
    optimize,
    `/photos/6/image?src=${encodeURIComponent(
      '/photos/6?v=1&w=2'
    )}&size=1600&quality=30`
  );
  assert.equal(
    withQuality.headers.Location,
    '/photos/6/image?src=%2Fphotos%2F6%3Fv%3D1%26w%3D2&size=1200&quality=30'
  );
});

test('a failed load is answered 400 and not kept, so the next request loads again', async t => {
  t.mock.method(console, 'error', () => {});
  let loads = 0;
  let failing = true;
  const optimize = createOptimizer({
    loadStaticAsset: async () => {
      loads++;
      if (failing) throw new Error('storage timed out');
      return BLUE;
    },
  });
  const failed = await getAll(optimize, [url(360), url(640)]);
  assert.deepEqual(statuses(failed), [400, 400]);
  assert.equal(loads, 1);
  failing = false;
  assert.equal((await get(optimize, url(360))).status, 200);
  assert.equal(loads, 2);
});

test('simultaneous requests share one read, and one encode per variant', async () => {
  const loadStaticAsset = assets(NOISY);
  const optimize = createOptimizer({ loadStaticAsset });
  const [small, sameSmall, alsoSmall, wide, sameWide] = await getAll(
    optimize,
    [360, 360, 360, 640, 640].map(s => url(s))
  );
  assert.deepEqual(loadStaticAsset.reads, ['/photo.jpg']);
  // One encode gives all its requests the same Buffer.
  assert.deepEqual([sameSmall.body, alsoSmall.body], [small.body, small.body]);
  assert.equal(sameWide.body, wide.body);
  assert.notDeepEqual(wide.body, small.body);
});

test('without loadStaticAsset a path is fetched from the app, on the port and with the cookie of the request', async t => {
  const seen = [];
  const app = http.createServer((req, res) => {
    seen.push([req.url, req.headers.cookie]);
    res.end(BLUE);
  });
  await new Promise(resolve => app.listen(0, resolve));
  t.after(() => app.close());
  const { port } = app.address();
  const optimize = createOptimizer();
  const cookie = 'session=1';
  const answers = [
    await get(optimize, url(360), {
      headers: { host: `localhost:${port}`, cookie },
    }),
    await get(optimize, `http://localhost:${port}${imageUrl('/b.jpg', 360)}`, {
      headers: { cookie },
    }),
    await get(optimize, imageUrl(`http://localhost:${port}/remote.jpg`, 360), {
      headers: { cookie },
    }),
  ];
  assert.deepEqual(statuses(answers), [200, 200, 200]);
  assert.deepEqual(seen, [
    ['/photo.jpg', cookie],
    ['/b.jpg', cookie],
    ['/remote.jpg', undefined],
  ]);
});

test('a domain matches itself and its subdomains, not names that end like it', async () => {
  const optimize = createOptimizer({
    domains: ['example.com'],
    loadStaticAsset: assets(BLUE),
  });
  const hosts = ['example.com', 'cdn.example.com', 'notexample.com'];
  const answers = await Promise.all(
    hosts.map(host => get(optimize, url(360), { headers: { host } }))
  );
  assert.deepEqual(statuses(answers), [200, 200, 400]);
});

test('a size that is no positive number is refused before any read', async () => {
  const loadStaticAsset = assets(BLUE);
  const optimize = createOptimizer({ loadStaticAsset });
  const answers = await getAll(optimize, [
    url(-360),
    url(0),
    url('640abc'),
    url(360.5),
    url('Infinity'),
  ]);
  assert.deepEqual(statuses(answers), Array(5).fill(400));
  assert.deepEqual(loadStaticAsset.reads, []);
});

test('data that is no image, or a cut-off one, is read again next time', async t => {
  t.mock.method(console, 'error', () => {});
  for (const bad of [Buffer.from('not an image'), NOISY.subarray(0, 1500)]) {
    let data = bad;
    let reads = 0;
    const optimize = createOptimizer({
      loadStaticAsset: () => (reads++, data),
    });
    assert.equal((await get(optimize, url(360))).status, 400);
    data = BLUE;
    assert.equal((await get(optimize, url(360))).status, 200);
    assert.equal(reads, 2);
  }
});

test('a cached image is measured once', async t => {
  const optimize = createOptimizer({ loadStaticAsset: assets(BLUE) });
  await get(optimize, url(360));
  const measured = t.mock.method(sharp.prototype, 'metadata');
  await getEach(optimize, [url(360), url(640), url(1600)]);
  assert.equal(measured.mock.callCount(), 0);
});

test('a src that only looks like another host is checked as this host', async () => {
  const loadStaticAsset = assets(BLUE);
  const optimize = createOptimizer({
    domains: ['cdn.example.com'],
    loadStaticAsset,
  });
  const srcs = [
    '//cdn.example.com/../photo.jpg',
    '/\\cdn.example.com/../photo.jpg',
  ];
  const answers = await getAll(
    optimize,
    srcs.map(src => imageUrl(encodeURIComponent(src), 360))
  );
  assert.deepEqual(
    answers.map(a => a.body),
    Array(2).fill('Bad request, the domain localhost is not allowed')
  );
  // A url of another scheme names no host either.
  const other = await get(
    optimize,
    'x:@cdn.example.com:3000/img-optimizer?src=/photo.jpg&size=360'
  );
  assert.equal(other.status, 400);
  assert.deepEqual(loadStaticAsset.reads, []);
});
