import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/firecrawl/route';
import { firecrawlCredential, connectOAuth, firecrawlStatus } from '@/lib/firecrawl-connection';

const records = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/config', () => ({ config: {
  appUrl: 'https://studio.example', jwtSecret: 'test-only-encryption-material',
  production: { firecrawlKey: '' }, redisUrl: 'redis://localhost'
} }));
vi.mock('@/autonomy/production-state', () => ({
  productionRedis: () => ({
    isOpen: true, connect: async () => {}, quit: async () => {},
    set: async (key: string, value: string) => {
      if (records.has(key)) return null;
      records.set(key, value);
      return 'OK';
    },
    get: async (key: string) => records.get(key) ?? null,
    eval: async (_: string, spec: {keys: string[]; arguments: string[]}) => {
      const [lock, name] = spec.keys;
      const [lease, payload] = spec.arguments;
      if (records.get(lock) !== lease) return 0;
      if (!name) records.delete(lock);
      else if (!payload) records.delete(name);
      else records.set(name, payload);
      return 1;
    }
  })
}));

const pass = 'owner-test-access-only';
const authorization = 'Basic ' + Buffer.from('owner:' + pass).toString('base64');
const key = 'fc-' + 'x'.repeat(28);
function write(body: object, origin = 'https://studio.example', auth = authorization) {
  return POST(new Request('https://studio.example/api/firecrawl', {
    method: 'POST', headers: { authorization: auth, origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }));
}
const credits = () => Response.json({ success: true, data: { remainingCredits: 0, planCredits: 5000 } });
beforeEach(() => {
  records.clear();
  vi.stubEnv('STUDIO_ACCESS_PASSWORD', pass);
  vi.stubGlobal('fetch', vi.fn(async () => credits()));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('rejects unauthenticated, cross-origin and excessive payloads before sending a credential', async () => {
  expect((await GET(new Request('https://studio.example/api/firecrawl'))).status).toBe(401);
  expect((await write({ action: 'save', key }, 'https://outside.example')).status).toBe(403);
  expect((await write({ action: 'save', key }, undefined, 'Basic Zm9v')).status).toBe(403);
  expect((await write({ action: 'save', key: 'a'.repeat(2500) })).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

it('encrypts valid keys and exposes the team balance only, even with zero remaining credits', async () => {
  const response = await write({ action: 'save', key: '  ' + key + ' ' });
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(JSON.stringify(await response.json())).not.toContain(key);
  expect(fetch).toHaveBeenCalledWith('https://api.firecrawl.dev/v2/team/credit-usage',
    expect.objectContaining({ redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer ' + key }) }));
  expect([...records.values()].join('')).not.toContain(key);
  expect(await firecrawlCredential()).toBe(key);
  expect(await firecrawlStatus()).toMatchObject({ kind: 'key', remainingCredits: 0, planCredits: 5000 });
  expect((await write({ action: 'disconnect' })).status).toBe(200);
  await expect(firecrawlCredential()).rejects.toMatchObject({ code: 'missing' });
});

it('preserves a working connection when verification fails and suppresses upstream errors', async () => {
  await write({ action: 'save', key });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(key, { status: 403 })));
  const failed = await write({ action: 'save', key: key + 'new' });
  expect(await failed.json()).toEqual({ ok: false, error: 'forbidden' });
  expect(await firecrawlCredential()).toBe(key);
  for (const id of records.keys()) records.set(id, 'corrupt');
  expect((await firecrawlStatus()).kind).toBe('unavailable');
});

it('persists a rotated grant before using it again', async () => {
  await connectOAuth({ kind: 'oauth', teamId: 'test', accessToken: 'fco_old', refreshToken: 'fcr_old', expiresAt: 1 });
  const rotate = vi.fn(async () => Response.json({
    team_id: 'test', access_token: 'fco_next', refresh_token: 'fcr_next', expires_in: 3600
  }));
  vi.stubGlobal('fetch', rotate);
  expect(await firecrawlCredential()).toBe('fco_next');
  expect(await firecrawlCredential()).toBe('fco_next');
  expect(rotate).toHaveBeenCalledOnce();
  expect([...records.values()].join('')).not.toContain('fcr_next');
});
