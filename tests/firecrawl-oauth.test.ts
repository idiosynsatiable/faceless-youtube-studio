import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginFirecrawl, exchangeFirecrawl, firecrawlMetadata, refreshFirecrawl } from '@/lib/firecrawl-oauth';

vi.mock('@/lib/config', () => ({
  config: { appUrl: 'https://studio.example', jwtSecret: 'isolated unit test signing material' }
}));

function flow() {
  const start = beginFirecrawl();
  const authorize = new URL(start.location);
  const callback = new URL(firecrawlMetadata().redirect_uris[0]);
  callback.searchParams.set('state', authorize.searchParams.get('state')!);
  callback.searchParams.set('code', 'one-time-code');
  const cookie = start.cookie.split(';')[0];
  return { start, authorize, callback, cookie, request: () => new Request(callback, { headers: { cookie } }) };
}

const tokens = {
  access_token: 'fco_test_access', refresh_token: 'fcr_test_rotation',
  expires_in: 3600, team_id: 'owner-team'
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Firecrawl OAuth', () => {
  it('binds the PKCE verifier to the signed state and fixed HTTPS redirect', async () => {
    const { start, authorize, cookie, request } = flow();
    expect(start.cookie).toContain('Max-Age=600; Path=/; Secure; HttpOnly; SameSite=Lax');
    expect(authorize.origin).toBe('https://www.firecrawl.dev');
    expect(authorize.searchParams.get('client_id')).toBe('https://studio.example/api/firecrawl/client');
    expect(authorize.searchParams.get('redirect_uri')).toBe('https://studio.example/api/firecrawl/callback');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    const verifier = cookie.split('=')[1];
    expect(authorize.searchParams.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(start.location).not.toContain(verifier);
    const fetcher = vi.fn(async (_input: string, _options: RequestInit) => Response.json(tokens));
    vi.stubGlobal('fetch', fetcher);
    expect(await exchangeFirecrawl(request())).toMatchObject({ teamId: 'owner-team', kind: 'oauth' });
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('https://www.firecrawl.dev/api/oauth/token');
    expect(options.redirect).toBe('error');
    expect((options.body as URLSearchParams).get('code_verifier')).toBe(verifier);
  });

  it('rejects cross-session, wrong origin, altered and expired redirects before exchanging', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const a = flow();
    const b = flow();
    await expect(exchangeFirecrawl(new Request(a.callback, { headers: { cookie: b.cookie } }))).rejects.toThrow();
    await expect(exchangeFirecrawl(new Request(a.callback, { headers: { cookie: a.cookie, host: 'wrong.example' } }))).rejects.toThrow();
    a.callback.searchParams.set('state', 'altered');
    await expect(exchangeFirecrawl(a.request())).rejects.toThrow();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
    await expect(exchangeFirecrawl(b.request())).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not call the token endpoint on cancellation', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const { callback, request } = flow();
    callback.searchParams.delete('code');
    callback.searchParams.set('error', 'access_denied');
    expect(await exchangeFirecrawl(request())).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rotates exactly once and rejects team changes', async () => {
    const grant = { kind: 'oauth' as const, teamId: 'owner-team', accessToken: 'fco_old', refreshToken: 'fcr_old', expiresAt: 1 };
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(tokens))
      .mockResolvedValueOnce(Response.json({ ...tokens, refresh_token: 'fcr_later', team_id: 'different' }));
    vi.stubGlobal('fetch', fetcher);
    const rotated = await refreshFirecrawl(grant);
    expect(rotated.refreshToken).toBe(tokens.refresh_token);
    expect(fetcher).toHaveBeenCalledOnce();
    await expect(refreshFirecrawl(rotated)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
