import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/research/topic/route';
import { productionRedis } from '@/autonomy/production-state';
import { config } from '@/lib/config';

// No external account or production database is used. Redis DB 9 belongs to
// the disposable GitHub Actions service. Only this test's keys are removed.
vi.mock('@/lib/config', () => ({ config: {
  appUrl: 'https://studio.example', redisUrl: 'redis://127.0.0.1:6379/9',
  jwtSecret: 'topic-search-testing-only', production: { region: 'US', firecrawlKey: 'test-token' }
} }));
vi.mock('@/autonomy/topic-guide', () => ({
  TOPICS: Array.from({ length: 14 }, (_, i) => ({ id: 'item-' + i, query: 'museum archives ' + i }))
}));

const origin = 'https://studio.example';
const password = 'test-only-owner-password';
const authorization = 'Basic ' + Buffer.from('owner:' + password).toString('base64');
const send = (id: number) => post({ id: 'item-' + id });
function post(data: unknown, extra: Record<string,string> = {}, query = '') {
  return POST(new Request(origin + '/api/research/topic' + query, {
    method: 'POST', headers: { authorization, origin, 'content-type': 'application/json', ...extra },
    body: JSON.stringify(data)
  }));
}
const provider = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
  success: true, data: { web: [
    { title: '  Catalog  ', url: 'https://art.example.org/item?utm_source=hidden', description: 'omit body', markdown: 'omit text' },
    { title: 'Discard insecure URL', url: 'http://example.org' }
  ] }
}));
beforeEach(() => {
  config.production.firecrawlKey = 'test-token';
  vi.stubEnv('STUDIO_ACCESS_PASSWORD', password);
  vi.stubGlobal('fetch', provider);
  provider.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('requires owner proof and exactly one valid topic or custom query', async () => {
  const valid = { id: 'item-0' };
  expect((await post(valid, { authorization: '' })).status).toBe(403);
  expect((await post(valid, { origin: 'https://other.example' })).status).toBe(403);
  expect((await post(valid, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  expect((await post(valid, {}, '?extra=1')).status).toBe(403);
  expect((await post(valid, { 'content-type': 'text/plain' })).status).toBe(400);
  for (const invalid of [
    null, [], {}, { id: 1 }, { id: 'invalid' }, { id: '1'.repeat(2049) }, { ...valid, query: 'free text' },
    { query: false }, { query: '   ' }, { query: 'a'.repeat(301) }, { query: 'a\nb' }, { query: 'a\u0000b' },
    { query: 'a\u200bb' }, { ...valid, window: null }, { ...valid, window: 'today' }, { ...valid, refresh: 1 },
    { ...valid, url: 'https://other.example' }, { query: 'hello', id: null }
  ]) {
    expect((await post(invalid)).status).toBe(400);
  }
  expect(provider).not.toHaveBeenCalled();
});

describe.skipIf(process.env.GITHUB_ACTIONS !== 'true')('manual discovery with disposable Redis', () => {
  const prefix = 'faceless:research:manual:v2:';
  const redis = productionRedis(config.redisUrl);
  async function clear() {
    const keys = await redis.keys(prefix + '*');
    if (keys.length) await redis.del(keys);
  }
  beforeAll(async () => { await redis.connect(); });
  beforeEach(clear);
  afterAll(async () => {
    if (redis.isOpen) {
      await clear();
      await redis.quit();
    }
  });

  it('uses the catalog query without a date cutoff and caches projected results for 24 hours', async () => {
    const response = await send(0);
    const hits = [{ title: 'Catalog', url: 'https://art.example.org/item', publisher: 'example.org' }];
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ ok: true, cached: false, hits });
    expect(await (await send(0)).json()).toEqual({ ok: true, cached: true, hits });
    expect(provider).toHaveBeenCalledOnce();
    const search = JSON.parse(String(provider.mock.calls[0][1].body));
    expect(search).toMatchObject({ query: 'museum archives 0', country: 'US' });
    expect(search).not.toHaveProperty('tbs');
    expect(search).not.toHaveProperty('scrapeOptions');
    const [key] = await redis.keys(prefix + '*');
    expect(await redis.ttl(key)).toBeGreaterThan(86_390);
    expect(JSON.parse((await redis.get(key))!)).toEqual(hits);
  });

  it('prevents a second same-topic charge even on concurrent requests', async () => {
    const responses = await Promise.all([send(2), send(2)]);
    expect(responses.some(response => response.ok)).toBe(true);
    expect(responses.every(response => response.ok || response.status === 409)).toBe(true);
    expect(provider).toHaveBeenCalledOnce();
  });

  it('never returns provider errors and releases failed leases', async () => {
    config.production.firecrawlKey = '';
    expect(await (await send(0)).json()).toEqual({ok:false, error:'missing'});
    expect(provider).not.toHaveBeenCalled();
    config.production.firecrawlKey = 'test-token';
    provider.mockRejectedValueOnce(new Error('never echo provider details'));
    expect(await (await send(0)).json()).toEqual({ok:false, error:'provider'});
    expect((await send(0)).ok).toBe(true);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('normalizes owner terms, separates time windows and allows deliberate refreshes', async () => {
    const query = 'museum archives 0';
    expect((await post({ query: '   museum    archives  0  ' })).ok).toBe(true);
    const search = JSON.parse(String(provider.mock.calls[0][1].body));
    expect(search).toMatchObject({ query, country: 'US' });
    expect(search).not.toHaveProperty('tbs');
    expect((await (await post({ query, window: 'all' })).json()).cached).toBe(true);
    expect((await (await send(0)).json()).cached).toBe(false);
    for (const window of ['week', 'month', 'year']) {
      expect((await (await post({ query, window })).json()).cached).toBe(false);
      expect((await (await post({ query, window })).json()).cached).toBe(true);
    }
    expect((await (await post({ query, refresh: true })).json()).cached).toBe(false);
    expect(provider).toHaveBeenCalledTimes(6);
    const keys = await redis.keys(prefix + '*');
    expect(keys).toHaveLength(5);
    expect(keys.join('')).not.toContain(query);
    provider.mockResolvedValueOnce(new Response(null, {status: 429}));
    expect(await (await post({ query, refresh: true })).json()).toEqual({ok:false, error:'limited'});
    expect((await (await post({ query })).json()).cached).toBe(true);
  });

  it('does not cap manual topics at twelve searches', async () => {
    for (let i = 0; i < 13; i++) expect((await send(i)).ok).toBe(true);
    expect((await post({query: 'x'.repeat(300)})).ok).toBe(true);
    expect(provider).toHaveBeenCalledTimes(14);
  });
});
