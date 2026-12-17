import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/firecrawl/handoff/route';
import { approvePendingFirecrawl } from '@/lib/firecrawl-handoff';
import { disconnectFirecrawl, firecrawlCredential, firecrawlStatus } from '@/lib/firecrawl-connection';

// Only the disposable Redis service in Actions. Its DB 13 is separate from
// the legacy device pairing tests. No provider requests leave this test.
vi.mock('@/lib/config', () => ({ config: {
  appUrl: 'https://studio.example', jwtSecret: 'test-only-handoff-material',
  redisUrl: 'redis://127.0.0.1:6379/13', production: { firecrawlKey: '' }
} }));

const origin = 'https://studio.example';
const key = 'fc-' + randomBytes(32).toString('hex');
const send = (body: object, extra: Record<string, string> = {}) =>
  POST(new Request(origin + '/api/firecrawl/handoff', {
    method: 'POST', headers: { origin, 'content-type': 'application/json', ...extra },
    body: JSON.stringify(body)
  }));
const submit = { action: 'submit', key };
const status = async (cookie: string) => (await send({ action: 'status' }, { cookie })).json();
function approve(id: string, ms = 1_200_000) {
  const value = 'pending:' + id.replaceAll('-', '') + ':' + (Date.now() + ms);
  vi.stubEnv('FIRECRAWL_PAIR_APPROVAL', value);
  return approvePendingFirecrawl();
}

beforeEach(() => {
  vi.stubEnv('STUDIO_ACCESS_PASSWORD', 'test-only-handoff-owner');
  vi.stubEnv('JWT_SECRET', 'test-only-handoff-material');
  vi.stubEnv('FIRECRAWL_PAIR_APPROVAL', '');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    success: true, data: { remainingCredits: 4500, planCredits: 5000 }
  })));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('rejects cross-origin requests and malformed submissions before contacting Firecrawl', async () => {
  expect((await send(submit, { origin: 'https://other.example' })).status).toBe(403);
  expect((await send(submit, { origin: 'null' })).status).toBe(403);
  expect((await send(submit, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  expect((await send(submit, { 'content-type': 'text/plain' })).ok).toBe(false);
  expect((await send({ ...submit, key: 'fc-' + 'x'.repeat(3000) })).ok).toBe(false);
  expect([400, 422]).toContain((await send({ ...submit, key: 'wrong-format' })).status);
  expect((await send({ action: 'disconnect' })).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it.skipIf(process.env.GITHUB_ACTIONS !== 'true')(
  'restores an encrypted receipt after refresh and completes once after the phone leaves',
  async () => {
    expect((await firecrawlStatus()).kind).toBe('none');
    const response = await send(submit);
    expect(response.ok).toBe(true);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const header = response.headers.get('set-cookie') ?? '';
    expect(header).toMatch(/;\s*HttpOnly\b/i);
    expect(header).toMatch(/;\s*Secure\b/i);
    expect(header).toMatch(/;\s*SameSite=Strict\b/i);
    expect(header).not.toContain(key);
    const cookie = header.split(';')[0];
    const pending = await response.json();
    expect(pending).toMatchObject({ ok: true, state: 'pending' });
    expect(pending.id).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){5}$/);
    expect(pending.expiresAt).toBeGreaterThan(Date.now());
    expect(pending.expiresAt).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
    expect(JSON.stringify(pending)).not.toContain(key);
    expect(await status(cookie)).toEqual(pending);
    expect(JSON.stringify(await status(''))).not.toContain(pending.id);
    expect((await send({ action: 'approve', id: pending.id }, { cookie })).ok).toBe(false);
    await approve(randomBytes(12).toString('hex'));
    await approve(pending.id, -10_000);
    vi.stubEnv('FIRECRAWL_PAIR_APPROVAL', 'pending:invalid:0');
    await approvePendingFirecrawl();
    expect((await firecrawlStatus()).kind).toBe('none');
    expect(fetch).not.toHaveBeenCalled();

    // From here through activation, no open browser, cookie or device is needed.
    await approve(pending.id);
    expect(await firecrawlCredential()).toBe(key);
    expect(await firecrawlStatus()).toMatchObject({kind: 'key', remainingCredits: 4500});
    expect(await status(cookie)).toEqual({ ok: true, state: 'saved' });
    expect(fetch).toHaveBeenCalledTimes(1);

    const other = await send({ ...submit, key: key + 'other' });
    const next = await other.json();
    if (next.state === 'pending') await approve(next.id);
    expect(await firecrawlCredential()).toBe(key);
    await disconnectFirecrawl();
    await approve(pending.id);
    expect((await firecrawlStatus()).kind).toBe('none');
    expect(fetch).toHaveBeenCalledTimes(1);
  }
);
