import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { productionRedis } from '@/autonomy/production-state';
import { config } from '@/lib/config';
import { loadStudioOpenAIKey, saveStudioOpenAIKey, studioOpenAIConfigured } from '@/lib/openai-connection';

vi.mock('@/lib/config', () => ({ config: {
  appUrl: 'https://studio.example', redisUrl: 'redis://127.0.0.1:6379/8',
  jwtSecret: '', ai: { enabled: false, apiKey: '' }
} }));

const fixture = () => 'sk-proj-' + randomBytes(38).toString('base64url');
beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', '');
  config.jwtSecret = randomBytes(32).toString('hex');
});
afterEach(() => {
  vi.unstubAllEnvs();
  config.ai.enabled = false;
  config.appUrl = 'https://studio.example';
});

it('rejects malformed keys and respects an existing deployment without any provider request', async () => {
  const provider = vi.fn(async () => new Response());
  const key = fixture();
  for (const bad of ['', 'sk-proj-abc', 'Bearer ' + key, key + '\r\n', key + ' ', key.repeat(16)]) {
    expect(await saveStudioOpenAIKey(bad, provider)).toBe('invalid');
  }
  vi.stubEnv('OPENAI_API_KEY', fixture());
  expect(await saveStudioOpenAIKey(key, provider)).toBe('occupied');
  expect(await loadStudioOpenAIKey()).toBe('');
  expect(await studioOpenAIConfigured()).toBe(true);
  vi.stubEnv('OPENAI_API_KEY', '');
  config.ai.enabled = true;
  expect(await saveStudioOpenAIKey(key, provider)).toBe('occupied');
  expect(provider).not.toHaveBeenCalled();
});

it('reports unavailable storage separately from an empty record', async () => {
  config.jwtSecret = 'change_me_with_secure_local_secret';
  const provider = vi.fn(async () => new Response());
  expect(await saveStudioOpenAIKey(fixture(), provider)).toBe('unavailable');
  await expect(studioOpenAIConfigured()).rejects.toThrow('OpenAI credential storage unavailable');
  await expect(loadStudioOpenAIKey()).rejects.toThrow('OpenAI credential storage unavailable');
  expect(provider).not.toHaveBeenCalled();
});

it.skipIf(process.env.GITHUB_ACTIONS !== 'true')('verifies with a fixed read-only request and persists a single encrypted project key', async () => {
  const address = 'faceless:integrations:openai:project-key:v1';
  const redis = productionRedis(config.redisUrl);
  await redis.connect();
  let created = false;
  try {
    expect(await studioOpenAIConfigured()).toBe(false);
    expect(await loadStudioOpenAIKey()).toBe('');
    const keys = [fixture(), fixture()];
    expect(await saveStudioOpenAIKey(keys[0], async () => new Response(null, { status: 401 }))).toBe('invalid');
    expect(await saveStudioOpenAIKey(keys[0], async () => new Response(null, { status: 429 }))).toBe('unavailable');
    expect(await saveStudioOpenAIKey(keys[0], async () => Response.json({}))).toBe('unavailable');
    expect(await saveStudioOpenAIKey(keys[0], async () => { throw new Error(keys[0]); })).toBe('unavailable');
    expect(await redis.exists(address)).toBe(0);

    let requests = 0;
    const results = await Promise.all(keys.map(key => saveStudioOpenAIKey(key, async (url, opts) => {
      if (String(url) !== 'https://api.openai.com/v1/models' || opts?.method !== 'GET' ||
          opts.redirect !== 'error' || opts.cache !== 'no-store' || !opts.signal || opts.body ||
          new Headers(opts.headers).get('authorization') !== 'Bearer ' + key) return new Response(null, { status: 400 });
      requests++;
      return Response.json({ data: [{ id: 'model-for-tests' }] });
    })));
    created = results.includes('saved');
    expect([...results].sort()).toEqual(['occupied', 'saved']);
    expect(requests).toBeGreaterThan(0);
    const record = await redis.get(address);
    expect(record).toBeTruthy();
    expect(keys.some(key => record?.includes(key))).toBe(false);
    expect(await studioOpenAIConfigured()).toBe(true);
    expect(await loadStudioOpenAIKey() === keys[results.indexOf('saved')]).toBe(true);
    const provider = vi.fn(async () => new Response());
    expect(await saveStudioOpenAIKey(fixture(), provider)).toBe('occupied');
    expect(provider).not.toHaveBeenCalled();
    config.appUrl = 'https://another-studio.example';
    await expect(loadStudioOpenAIKey()).rejects.toThrow('OpenAI credential storage unavailable');
  } finally {
    if (created) await redis.del(address);
    await redis.quit();
  }
});
