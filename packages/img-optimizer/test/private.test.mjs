import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createOptimizer } from 'img-optimizer/server';
import { noisyJpeg, solidJpeg, photoStore } from './fixtures.mjs';

test('load serves the image at the pathname, given as an option or per call', async () => {
  for (const via of ['options', 'per call']) {
    const store = await photoStore();
    const optimizer =
      via === 'options'
        ? createOptimizer({ load: store.load })
        : createOptimizer();
    const request = (query, headers = {}) =>
      optimizer({
        url: `/photos/5/image?${query}`,
        headers: { accept: 'image/webp', ...headers },
        ...(via === 'per call' && { load: store.load }),
      });

    const first = await request('size=640&src=/other.jpg');
    assert.equal(first.status, 200, via);
    assert.deepEqual(first.headers, {
      'Content-Type': 'image/webp',
      ETag: 'W/"v1-webp-640-default"',
      'Cache-Control': 'private, no-cache',
      Vary: 'Accept',
      'X-Content-Type-Options': 'nosniff',
    });
    assert.equal((await sharp(first.body).metadata()).width, 640);
    const versioned = await request('size=640&v=v1');
    assert.deepEqual(
      [versioned.status, versioned.headers['Cache-Control']],
      [200, 'private, max-age=86400']
    );
    const notModified = await request('size=640', {
      'if-none-match': 'W/"v1-webp-640-default"',
    });
    assert.deepEqual(
      [notModified.status, notModified.body, notModified.headers.ETag],
      [304, null, 'W/"v1-webp-640-default"']
    );
    const response = new Response(notModified.body, notModified);
    assert.equal(response.status, 304);

    store.etag = 'v2';
    store.data = await solidJpeg(1200, 800, 'red');
    const replaced = await request('size=640', {
      'if-none-match': 'W/"v1-webp-640-default"',
    });
    assert.deepEqual(
      [replaced.status, replaced.headers.ETag],
      [200, 'W/"v2-webp-640-default"']
    );
    assert.notDeepEqual(replaced.body, first.body);

    store.data = null;
    const deleted = await request('size=640');
    assert.deepEqual(
      [deleted.status, deleted.body, deleted.headers],
      [
        404,
        'Not found',
        {
          'Content-Type': 'text/plain',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      ]
    );
    assert.deepEqual(
      [...new Set(store.calls.map(([src]) => src))],
      ['/photos/5/image']
    );
    assert.deepEqual(
      store.calls.map(([, etag]) => etag),
      [undefined, 'v1', 'v1', 'v1', 'v2']
    );
  }
});

test('an ETag the browser kept answers 304 without encoding, even on a cold cache', async t => {
  const store = await photoStore();
  const encodes = t.mock.method(sharp.prototype, 'toBuffer');
  const request = (size, ifNoneMatch) =>
    createOptimizer({ load: store.load })({
      url: `/photos/5/image?size=${size}`,
      headers: { Accept: 'image/webp', 'If-None-Match': ifNoneMatch },
    });
  const cold = await request(640, 'W/"v1-webp-640-default"');
  assert.deepEqual([cold.status, cold.body], [304, null]);
  assert.deepEqual(store.calls, [['/photos/5/image', 'v1']]);
  assert.equal(encodes.mock.callCount(), 0);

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
    ].map(ifNoneMatch => request(640, ifNoneMatch))
  );
  assert.deepEqual(
    answers.map(r => `${r.status} ${r.headers.ETag}`),
    [
      ...Array(6).fill('200 W/"v1-webp-640-default"'),
      '304 W/"v1-webp-640-default"',
    ]
  );
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, undefined, undefined, 'fake', undefined, undefined, undefined]
  );

  store.calls = [];
  const repeated = await request(640, ['"other"', 'W/"v1-webp-640-default"']);
  assert.deepEqual(
    [repeated.status, store.calls],
    [304, [['/photos/5/image', 'v1']]]
  );
  store.data = null;
  assert.equal((await request(640, '*')).status, 404);
});

test('an etag holding a comma matches its ETag, warm or cold', async () => {
  const store = await photoStore();
  store.etag = 'v1,2';
  const request = (optimize, ifNoneMatch) =>
    optimize({
      url: '/photos/5/image?size=640',
      headers: { accept: 'image/webp', 'if-none-match': ifNoneMatch },
    });
  const optimize = createOptimizer({ load: store.load });
  const { headers } = await request(optimize);
  assert.equal(headers.ETag, 'W/"v1,2-webp-640-default"');
  const warm = await request(optimize, headers.ETag);
  const cold = await request(
    createOptimizer({ load: store.load }),
    `"x", ${headers.ETag}`
  );
  assert.deepEqual([warm.status, cold.status], [304, 304]);
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, 'v1,2', 'v1,2']
  );
});

test('a 304 keeps its variant recently used', async () => {
  const data = await noisyJpeg(1200, 800);
  const variant = await sharp(data)
    .resize({ width: 640 })
    .webp({ quality: 65 })
    .toBuffer();
  const fullReads = [];
  const optimize = createOptimizer({
    cacheSizeMb: (variant.length * 2.5) / 1024 / 1024,
    load: (src, etag) => {
      if (etag === 'v1') return { etag: 'v1' };
      fullReads.push(src);
      return { etag: 'v1', data };
    },
  });
  const request = (id, ifNoneMatch) =>
    optimize({
      url: `/photos/${id}/image?size=640`,
      headers: { accept: 'image/webp', 'if-none-match': ifNoneMatch },
    });
  await request('a');
  await request('b');
  const revalidated = await request('a', 'W/"v1-webp-640-default"');
  await request('c');
  const again = await request('a');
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
  const variant = await sharp(store.data)
    .resize({ width: 640 })
    .webp({ quality: 65 })
    .toBuffer();
  let release;
  const checking = new Promise(resolve => (release = resolve));
  const optimize = createOptimizer({
    cacheSizeMb: (variant.length * 1.5) / 1024 / 1024,
    load: async (src, etag) => {
      if (src === '/photos/6/image') return { etag: 'o', data: other };
      if (etag) await checking;
      return store.load(src, etag);
    },
  });
  const request = id =>
    optimize({
      url: `/photos/${id}/image?size=640`,
      headers: { accept: 'image/webp' },
    });
  const first = await request(5);
  const again = request(5);
  await request(6);
  release();
  const answer = await again;
  Object.assign(store, { etag: 'v2', data: other });
  const replaced = await request(5);
  assert.equal(replaced.headers.ETag, 'W/"v2-webp-640-default"');
  assert.deepEqual([answer.status, answer.body], [200, first.body]);
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, 'v1', undefined, 'v1']
  );
});

test('a photo is read and opened once for all its widths and formats', async t => {
  const store = await photoStore();
  const opens = t.mock.method(sharp.prototype, 'rotate');
  const request = (optimize, size, accept = 'image/webp') =>
    optimize({ url: `/photos/5/image?size=${size}`, headers: { accept } });
  const optimize = createOptimizer({ load: store.load });
  const answers = [];
  for (const [size, accept] of [
    [360, 'image/webp'],
    [640, 'image/webp'],
    [1024, 'image/avif'],
  ]) {
    answers.push(await request(optimize, size, accept));
  }
  const decoded = await Promise.all(
    answers.map(async ({ status, body }) => {
      const { width, format } = await sharp(body).metadata();
      return [status, width, format];
    })
  );
  assert.deepEqual(decoded, [
    [200, 360, 'webp'],
    [200, 640, 'webp'],
    [200, 1024, 'heif'],
  ]);
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, 'v1', 'v1']
  );
  assert.equal(opens.mock.callCount(), 1);

  store.calls = [];
  opens.mock.resetCalls();
  const fresh = createOptimizer({ load: store.load });
  const simultaneous = await Promise.all(
    [360, 640].map(size => request(fresh, size))
  );
  assert.deepEqual(
    simultaneous.map(r => r.status),
    [200, 200]
  );
  assert.deepEqual(store.calls, [['/photos/5/image', undefined]]);
  assert.equal(opens.mock.callCount(), 1);
});

test('a load that ignores the etag still opens the photo once', async t => {
  const data = await solidJpeg(1200, 800, 'blue');
  const opens = t.mock.method(sharp.prototype, 'rotate');
  const optimize = createOptimizer({ load: () => ({ etag: 'v1', data }) });
  const request = (size, accept, ifNoneMatch) =>
    optimize({
      url: `/photos/5/image?size=${size}`,
      headers: { accept, 'if-none-match': ifNoneMatch },
    });
  const answers = [
    await request(360, 'image/webp'),
    await request(1024, 'image/avif'),
    await request(360, 'image/webp', 'W/"v1-webp-360-default"'),
  ];
  assert.deepEqual(
    answers.map(r => r.status),
    [200, 200, 304]
  );
  assert.equal(opens.mock.callCount(), 1);
});

test('a width asked for while another encodes shares its read', async t => {
  const store = await photoStore();
  const opens = t.mock.method(sharp.prototype, 'rotate');
  const toBuffer = sharp.prototype.toBuffer;
  let encodeStarted;
  const encoding = new Promise(resolve => (encodeStarted = resolve));
  t.mock.method(sharp.prototype, 'toBuffer', function (...args) {
    encodeStarted();
    return toBuffer.apply(this, args);
  });
  const optimize = createOptimizer({ load: store.load });
  const request = (size, accept) =>
    optimize({ url: `/photos/5/image?size=${size}`, headers: { accept } });
  const first = request(1600, 'image/avif');
  await encoding;
  const answers = await Promise.all([first, request(640, 'image/webp')]);
  assert.deepEqual(
    answers.map(r => r.status),
    [200, 200]
  );
  assert.deepEqual(store.calls, [['/photos/5/image', undefined]]);
  assert.equal(opens.mock.callCount(), 1);
});

test('a replaced or deleted photo never answers from its cached original', async () => {
  const store = await photoStore();
  const optimize = createOptimizer({ load: store.load });
  const color = async size => {
    const { status, body } = await optimize({
      url: `/photos/5/image?size=${size}`,
      headers: { accept: 'image/webp' },
    });
    if (status !== 200) return status;
    const pixel = (await sharp(body).raw().toBuffer()).subarray(0, 3);
    return [...pixel].map(channel => (channel < 128 ? 0 : 255));
  };
  assert.deepEqual(await color(360), [0, 0, 255]);
  store.etag = 'v2';
  store.data = await solidJpeg(1200, 800, 'red');
  assert.deepEqual(await color(640), [255, 0, 0]);
  assert.deepEqual(await color(1024), [255, 0, 0]);
  assert.deepEqual(await color(360), [255, 0, 0]);
  store.data = null;
  assert.equal(await color(1280), 404);
  assert.deepEqual(
    store.calls.map(([, etag]) => etag),
    [undefined, 'v1', 'v2', 'v2', 'v2']
  );
});

test('a revalidation for a replaced photo replaces the stale original', async () => {
  const store = await photoStore();
  const v1 = store.data;
  const v2 = await noisyJpeg(1200, 800);
  // The second budget has room for v1's original beside its variant, not for v2's.
  for (const cacheSizeMb of [undefined, (v1.length * 2) / 1024 / 1024]) {
    Object.assign(store, { etag: 'v1', data: v1, calls: [] });
    const optimize = createOptimizer({ cacheSizeMb, load: store.load });
    const request = (size, ifNoneMatch) =>
      optimize({
        url: `/photos/5/image?size=${size}`,
        headers: { accept: 'image/webp', 'if-none-match': ifNoneMatch },
      });
    assert.equal((await request(360)).status, 200);
    Object.assign(store, { etag: 'v2', data: v2 });
    // As when another server answered this width after the replacement.
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await request(640, 'W/"v2-webp-640-default"')).status);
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
  const { status, body } = await createOptimizer()({
    url: '/photos/5/image?size=640',
    headers: { accept: 'image/avif' },
    load: () => ({ etag: 'v1', data: new Uint8Array(narrow).buffer }),
  });
  assert.equal(status, 200);
  const { width, format } = await sharp(body).metadata();
  assert.deepEqual([width, format], [500, 'heif']);
});

test('a size or quality load is not configured for is a bad request', async () => {
  const store = await photoStore();
  const answers = await Promise.all(
    [
      'size=500',
      'size=abc',
      'size=640.0',
      'size=+640',
      '',
      'size=640&quality=0',
      'size=640&quality=101',
      'size=640&quality=60.5',
      'size=640&quality=60abc',
      'size=640&quality=1e2',
      'size=640&quality=100.9',
    ].map(query =>
      createOptimizer({ load: store.load })({ url: `/photos/5/image?${query}` })
    )
  );
  assert.deepEqual(
    answers.map(r => [r.status, r.body, r.headers]),
    Array(11).fill([
      400,
      'Bad request',
      {
        'Content-Type': 'text/plain',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    ])
  );
  assert.deepEqual(store.calls, []);
});

test('a failing load or encode rejects and is not kept', async () => {
  const jpeg = await solidJpeg(1200, 800, 'blue');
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
  const request = () => optimize({ url: '/photos/5/image?size=640' });
  await assert.rejects(request(), /storage timed out/);
  answer = () => ({ etag: 'v1', data: Buffer.from('not an image') });
  await Promise.all([assert.rejects(request()), assert.rejects(request())]);
  answer = () => ({ etag: 'v1', data: jpeg });
  assert.equal((await request()).status, 200);
  assert.equal(loads, 3);
});

test('distinct pathnames on one optimizer serve their own images', async () => {
  const routes = [
    ['/items/5/image', await solidJpeg(1200, 800, 'blue')],
    ['/partners/5/image', await solidJpeg(1200, 800, 'red')],
  ];
  const optimize = createOptimizer();
  const answers = await Promise.all(
    routes.map(([path, data]) =>
      optimize({
        url: `${path}?size=640`,
        headers: { accept: 'image/webp' },
        load: () => ({ etag: 'v1', data }),
      })
    )
  );
  const pixels = await Promise.all(
    answers.map(async ({ body }) =>
      [...(await sharp(body).raw().toBuffer()).subarray(0, 3)].map(channel =>
        channel < 128 ? 0 : 255
      )
    )
  );
  assert.deepEqual(pixels, [
    [0, 0, 255],
    [255, 0, 0],
  ]);
});

test('a colon in the path or etag never shares a read with another pair', async () => {
  const calls = [];
  const optimize = createOptimizer({
    load: async (src, etag) => {
      calls.push([src, etag]);
      return { etag };
    },
  });
  const answers = await Promise.all(
    [
      ['/a:b', 'c'],
      ['/a', 'b:c'],
    ].map(([path, etag]) =>
      optimize({
        url: `${path}?size=640`,
        headers: {
          accept: 'image/webp',
          'if-none-match': `W/"${etag}-webp-640-default"`,
        },
      })
    )
  );
  assert.deepEqual(
    answers.map(r => r.status),
    [304, 304]
  );
  assert.deepEqual(calls, [
    ['/a:b', 'c'],
    ['/a', 'b:c'],
  ]);
});

test('an empty source etag never shares a read with a load that has none', async () => {
  const data = await solidJpeg(1200, 800, 'blue');
  let failConditional;
  const conditional = new Promise((_, reject) => (failConditional = reject));
  const calls = [];
  const optimize = createOptimizer({
    // Room for the variant, not its original, so the cold width loads with no etag.
    cacheSizeMb: data.length / 2 / 1024 / 1024,
    load: async (src, etag) => {
      calls.push(etag);
      return etag === '' ? conditional : { etag: '', data };
    },
  });
  const request = (size, ifNoneMatch) =>
    optimize({
      url: `/photo?size=${size}`,
      headers: { accept: 'image/webp', 'if-none-match': ifNoneMatch },
    });
  const warm = await request(360);
  const answers = Promise.allSettled([
    request(360, warm.headers.ETag),
    request(640),
  ]);
  failConditional(new Error('conditional request failed'));
  const [conditionalAnswer, coldAnswer] = await answers;
  assert.equal(conditionalAnswer.status, 'rejected');
  assert.equal(coldAnswer.value?.status, 200);
  assert.deepEqual(calls, [undefined, '', undefined]);
});

test('a public ?src= of the same path and load never share a cache entry', async () => {
  const store = await photoStore();
  const publicJpeg = await solidJpeg(1200, 800, 'green');
  let publicLoads = 0;
  const optimize = createOptimizer();
  const publicRequest = () =>
    optimize({
      url: '/img-optimizer?src=/photos/5/image&size=640',
      headers: { accept: 'image/webp' },
      loadStaticAsset: () => {
        publicLoads++;
        return publicJpeg;
      },
    });
  const [before, secret] = await Promise.all([
    publicRequest(),
    optimize({
      url: '/photos/5/image?size=640',
      headers: { accept: 'image/webp' },
      load: store.load,
    }),
  ]);
  const after = await publicRequest();
  assert.deepEqual(
    [before.status, secret.status, after.status],
    [200, 200, 200]
  );
  assert.notDeepEqual(secret.body, before.body);
  assert.equal(after.body, before.body);
  assert.deepEqual(store.calls, [['/photos/5/image', undefined]]);
  assert.equal(publicLoads, 1);
});

test("a load answer's ETag names its quality slot, which a cold cache confirms", async () => {
  const store = await photoStore();
  const request = (optimize, quality, ifNoneMatch) =>
    optimize({
      url: `/photos/5/image?size=640&quality=${quality}`,
      headers: { accept: 'image/webp', 'if-none-match': ifNoneMatch },
    });
  const options = { load: store.load, qualities: [60] };
  const optimize = createOptimizer(options);
  const etags = [];
  for (const quality of [60, 77, 78]) {
    etags.push((await request(optimize, quality)).headers.ETag);
  }
  assert.deepEqual(etags, [
    'W/"v1-webp-640-60"',
    'W/"v1-webp-640-default"',
    'W/"v1-webp-640-default"',
  ]);
  const cold = await request(createOptimizer(options), 78, etags[2]);
  assert.equal(cold.status, 304);
});
