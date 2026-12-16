import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { POST } from '@/app/api/youtube/client/route';
import { GET as authorize } from '@/app/api/youtube/oauth/route';
import { config } from '@/lib/config';
import { youtubeClient } from '@/lib/youtube-client-store';
import { refreshAccessToken, exchangeAuthorizationCode } from '@/lib/youtube-client';
import { productionRedis } from '@/autonomy/production-state';

vi.mock('@/lib/config', () => ({ config: {
  appUrl: 'https://studio.example', jwtSecret: 'test-only-google-client',
  databaseUrl: 'test-only', redisUrl: 'redis://127.0.0.1:6379/10',
  youtube: { enabled: false, clientId: '', clientSecret: '', redirectUri: 'https://studio.example/api/youtube/callback' }
} }));

const origin = 'https://studio.example';
const owner = 'test-only-owner-password';
const headers = { origin, 'content-type': 'application/json',
  authorization: 'Basic ' + Buffer.from('owner:' + owner).toString('base64') };
const client = {clientId: '12345-studio.apps.googleusercontent.com',
  clientSecret: randomBytes(24).toString('hex'), redirectUri: origin + '/api/youtube/callback' };
const submit = (body: object, extra: Record<string,string> = {}) =>
  POST(new Request(origin + '/api/youtube/client', {method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body)}));

beforeEach(() => { vi.stubEnv('STUDIO_ACCESS_PASSWORD', owner); });
afterEach(() => { vi.unstubAllEnvs(); });

it('requires owner proof, exact origin, fixed callback, JSON and a Google Web client', async () => {
  expect((await submit(client, {authorization: ''})).status).toBe(403);
  expect((await submit(client, {origin: 'https://other.example'})).status).toBe(403);
  expect((await submit(client, {'sec-fetch-site': 'cross-site'})).status).toBe(403);
  expect((await submit(client, {'content-type': 'text/plain'})).status).toBe(400);
  expect((await submit({...client, clientSecret: 'x'.repeat(3000)})).status).toBe(400);
  expect((await submit({...client, token_uri: 'https://other.example'})).status).toBe(400);
  expect((await submit({...client, clientId:'wrong.example'})).status).toBe(422);
  expect((await submit({...client, clientSecret:'short'})).status).toBe(422);
  const bad = await submit({...client, redirectUri: client.redirectUri + '?redirect=external'});
  expect(await bad.json()).toEqual({ok: false, error: 'callback'});
});

it.skipIf(process.env.GITHUB_ACTIONS !== 'true')('imports once, encrypts at rest, authorizes and refreshes without secret disclosure', async () => {
  const redis = productionRedis(config.redisUrl);
  const address = 'faceless:integrations:youtube:web-client:v1';
  await redis.connect();
  try {
    expect((await redis.exists(address))).toBe(0);
    const response = await submit(client);
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ok:true});
    const stored = await redis.get(address);
    expect(stored).toBeTruthy();
    expect(stored?.includes(client.clientSecret)).toBe(false);
    expect(stored?.includes(client.clientId)).toBe(false);
    expect((await submit({...client,clientSecret: 'x'.repeat(32)})).status).toBe(409);
    expect(config.youtube.enabled).toBe(false);
    expect((await youtubeClient(config)).clientSecret === client.clientSecret).toBe(true);
    const partial = {...config.youtube, clientId: 'managed'};
    expect(await youtubeClient({...config, youtube:partial})).toEqual(partial);
    const redirect = await authorize(new Request(origin + '/api/youtube/oauth?connect=1&returnTo=uploads'));
    expect(redirect.status).toBe(302);
    const location = new URL(redirect.headers.get('location')!);
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('client_id')).toBe(client.clientId);
    expect(location.searchParams.get('redirect_uri')).toBe(client.redirectUri);
    expect(location.href.includes(client.clientSecret)).toBe(false);
    expect(location.searchParams.get('access_type')).toBe('offline');
    expect(redirect.headers.get('set-cookie')).toContain('HttpOnly');
    const calls: string[] = [];
    const provider: typeof fetch = async (url, init) => {
      expect(String(url)).toBe('https://oauth2.googleapis.com/token');
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('client_secret') === client.clientSecret).toBe(true);
      calls.push(body.get('grant_type')!);
      return Response.json({access_token:'test-access',refresh_token:'test-refresh',expires_in:3600});
    };
    const grant = await exchangeAuthorizationCode('test-code',provider);
    await refreshAccessToken(grant.refreshToken, provider);
    expect(calls).toEqual(['authorization_code','refresh_token']);
    await expect(youtubeClient({...config,jwtSecret:'a-different-test-secret'})).rejects.toThrow();
  } finally {
    await redis.del(address);
    await redis.quit();
  }
});
