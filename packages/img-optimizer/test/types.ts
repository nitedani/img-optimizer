import { createOptimizer, createPrivateOptimizer } from 'img-optimizer/server';

const optimize = createOptimizer({ domains: ['example.com'] });

export const withoutLoad = async (url: string) => {
  const result = await optimize({ url, headers: { accept: 'image/webp' } });
  const answer: Awaited<ReturnType<typeof optimize>> = result;
  const input: Parameters<typeof optimize>[0] = { url };
  return [
    result.body.length,
    answer.body.length,
    (await optimize(input)).body.length,
  ];
};

const load = async (src: string, etag?: string) =>
  etag === 'v1' ? { etag: 'v1' } : { etag: 'v1', data: new Uint8Array() };

export const withLoad = async () => {
  const perCall = await createPrivateOptimizer()({ url: '/photos/5', load });
  // @ts-expect-error a 304 has no body
  perCall.body.length;
  const fromOptions = await createPrivateOptimizer({ load })({
    url: '/photos/5',
  });
  // @ts-expect-error a 304 has no body
  fromOptions.body.length;
  // @ts-expect-error only a public optimizer checks domains
  createPrivateOptimizer({ load, domains: ['example.com'] });
  // @ts-expect-error a public optimizer has no load
  createOptimizer({ load });
};

export const addSize = (
  options: NonNullable<Parameters<typeof createOptimizer>[0]>
) => options.sizes?.push(512);

export const constQualities = createOptimizer({ qualities: [45, 65] as const });
