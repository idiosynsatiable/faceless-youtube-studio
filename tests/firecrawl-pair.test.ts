import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/firecrawl/pair/route';
import { disconnectFirecrawl, firecrawlCredential, firecrawlStatus } from '@/lib/firecrawl-connection';

// DB 14 in the throwaway Redis service in GitHub Actions. Never use an app
// database, even if REDIS_URL happens to be present in the test environment.
vi.mock('@/lib/config', () => ({ config: {
  appUrl: 'https://studio.example', jwtSecret: 'test-only-session-material',
  production: { firecrawlKey: '' }, redisUrl: 'redis://127.0.0.1:6379/14'
} }));
const origin = 'https://studio.example';
const device = randomBytes(32).toString('hex');
const id = createHash('sha256').update(Buffer.from(device, 'hex')).digest('hex').slice(0,16);
const key = 'fc-' + randomBytes(32).toString('hex');
const approve = (ms = 600_000) => vi.stubEnv('FIRECRAWL_PAIR_APPROVAL', id + ':' + (Date.now() + ms));
const submit = (data: object, host = origin, extra: Record<string,string> = {}) =>
  POST(new Request(origin + '/api/firecrawl/pair', {
    method: 'POST', body: JSON.stringify(data),
    headers: { origin: host, 'content-type': 'application/json', ...extra }
  }));
beforeEach(() => {
  vi.stubEnv('STUDIO_ACCESS_PASSWORD', 'owner-test-only-local');
  vi.stubEnv('FIRECRAWL_PAIR_APPROVAL', '');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    success: true, data: { remainingCredits: 4999, planCredits: 5000 }
  })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('does not contact Firecrawl or storage before time-limited device authorization', async () => {
  expect((await submit({ device, key })).status).toBe(403);
  approve(-100);
  expect((await submit({ device, key })).status).toBe(403);
  approve(36e5);
  expect((await submit({ device, key })).status).toBe(403);
  approve();
  const other = randomBytes(32).toString('hex');
  expect((await submit({ device: other, key })).status).toBe(403);
  expect((await submit({ device: id, key })).status).toBe(400);
  expect((await submit({ device, key }, 'https://third-party.example')).status).toBe(403);
  expect((await submit({ device, key }, origin, { 'sec-fetch-site': 'same-site' })).status).toBe(403);
  expect((await submit({ device, key, action: 'disconnect' })).status).toBe(400);
  expect((await submit({ device, key: 'a'.repeat(3500) })).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

it.skipIf(process.env.GITHUB_ACTIONS !== 'true')('verifies, inserts once in real Redis and never replaces an existing key', async () => {
  approve();
  expect((await firecrawlStatus()).kind).toBe('none');
  expect(await (await submit({ device })).json()).toEqual({ ok: true, ready: true });
  expect((await submit({ device, key: 'wrong-format' })).status).toBe(422);
  expect(fetch).not.toHaveBeenCalled();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(key, {status:401}));
  expect(await (await submit({ device, key })).json()).toEqual({ok:false,error:'invalid_key'});
  expect((await firecrawlStatus()).kind).toBe('none');
  const results = await Promise.all([submit({device,key}),submit({device,key})]);
  const replies = await Promise.all(results.map(r => r.json()));
  expect(replies).toContainEqual({ok:true,remainingCredits:4999,planCredits:5000});
  expect(JSON.stringify(replies)).not.toContain(key);
  expect(JSON.stringify(replies)).not.toContain(device);
  expect(await firecrawlCredential()).toBe(key);
  expect(await (await submit({device})).json()).toEqual({ok:true,saved:true});
  const issued = process.env.FIRECRAWL_PAIR_APPROVAL ?? '';
  approve(1200_000);
  expect((await submit({ device, key: key + 'new' })).status).toBe(409);
  expect(await firecrawlCredential()).toBe(key);
  await disconnectFirecrawl();
  vi.stubEnv('FIRECRAWL_PAIR_APPROVAL', issued);
  expect((await submit({ device, key })).status).toBe(409);
  expect(fetch).toHaveBeenCalledTimes(2);
});
