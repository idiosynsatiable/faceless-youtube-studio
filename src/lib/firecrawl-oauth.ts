import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config';

export type OAuthGrant = {
  kind: 'oauth';
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  teamId: string;
};

const issuer = 'https://www.firecrawl.dev/api/oauth/';
const resource = 'https://api.firecrawl.dev/';
const lifetime = 600;
const cookieName = '__Host-faceless-fc-pkce';
const cookieFlags = '; Path=/; Secure; HttpOnly; SameSite=Lax';
export const clearFlowCookie = cookieName + '=; Max-Age=0' + cookieFlags;

export function studioOrigin(): string {
  const url = new URL(config.appUrl);
  if (url.protocol !== 'https:' || ![url.origin, url.origin + '/'].includes(config.appUrl)) {
    throw new Error('Invalid Studio origin');
  }
  return url.origin;
}

export function firecrawlMetadata() {
  const base = studioOrigin() + '/api/firecrawl/';
  return {
    client_id: base + 'client',
    client_name: 'Faceless Studio',
    redirect_uris: [base + 'callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none'
  };
}

// The verifier stays in a host-only cookie. State signs its digest, origin and
// timestamp, so intercepting the redirect does not reveal the PKCE verifier.
function sign(verifier: string, stamp: string): string {
  const secret = config.jwtSecret;
  if (secret.trim().length < 16 || secret === 'change_me_with_secure_local_secret') {
    throw new Error('Studio signing key unavailable');
  }
  return createHmac('sha256', secret)
    .update(['faceless-firecrawl-state-v1', studioOrigin(), stamp, verifier].join('|'))
    .digest('base64url');
}

export function beginFirecrawl() {
  const client = firecrawlMetadata();
  const verifier = randomBytes(32).toString('base64url');
  const stamp = String(Date.now());
  const url = new URL('authorize', issuer);
  url.search = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: client.redirect_uris[0],
    response_type: 'code',
    scope: 'firecrawl:global offline_access',
    resource,
    state: stamp + '.' + sign(verifier, stamp),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256'
  }).toString();
  return { location: url.href, cookie: cookieName + '=' + verifier + '; Max-Age=' + lifetime + cookieFlags };
}

// Railway's TLS proxy may rewrite the request's internal URL. Never build
// redirects from request headers or accept a callback on another host.
export async function exchangeFirecrawl(request: Request): Promise<OAuthGrant | null> {
  const url = new URL(request.url);
  const client = firecrawlMetadata();
  const expected = new URL(client.redirect_uris[0]);
  const host = request.headers.get('host') ?? url.host;
  const params = url.searchParams;
  const verifier = request.headers.get('cookie')?.split(';').map(x => x.trim())
    .find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const match = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(params.get('state') ?? '');
  if (host.toLowerCase() !== expected.host || url.pathname !== expected.pathname ||
      !verifier || !/^[A-Za-z0-9_-]{43}$/.test(verifier) || !match ||
      params.getAll('state').length !== 1) throw new Error('Invalid authorization request');
  const age = Date.now() - Number(match[1]);
  if (age < 0 || age >= lifetime * 1000 ||
      !timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(verifier, match[1])))) {
    throw new Error('Invalid authorization state');
  }
  if (params.get('error') === 'access_denied') return null;
  const code = params.get('code');
  if (params.has('error') || params.getAll('code').length !== 1 || !code || code.length > 4096) {
    throw new Error('Missing authorization code');
  }
  return tokens({
    grant_type: 'authorization_code', code, code_verifier: verifier,
    redirect_uri: expected.href, resource
  });
}

async function tokens(fields: Record<string, string>): Promise<OAuthGrant> {
  const started = Date.now();
  const response = await fetch(issuer + 'token', {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ ...fields, client_id: firecrawlMetadata().client_id })
  });
  if (!response.ok) throw new Error('Firecrawl token exchange failed');
  const data = await response.json().catch(() => null);
  if (typeof data?.access_token !== 'string' || !/^fco_[!-~]+$/.test(data.access_token) ||
      typeof data.refresh_token !== 'string' || !/^fcr_[!-~]+$/.test(data.refresh_token) ||
      typeof data.team_id !== 'string' || !data.team_id.trim() ||
      !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 86400) {
    throw new Error('Invalid Firecrawl token response');
  }
  return {
    kind: 'oauth', accessToken: data.access_token, refreshToken: data.refresh_token,
    expiresAt: started + data.expires_in * 1000, teamId: data.team_id
  };
}

// Call under the connection store's lock. Reusing a refresh token revokes
// the whole grant, so never automatically retry a rotation.
export async function refreshFirecrawl(grant: OAuthGrant): Promise<OAuthGrant> {
  const next = await tokens({ grant_type: 'refresh_token', refresh_token: grant.refreshToken });
  if (next.teamId !== grant.teamId || next.refreshToken === grant.refreshToken) {
    throw new Error('Invalid Firecrawl token rotation');
  }
  return next;
}

export async function revokeFirecrawl(grant: OAuthGrant): Promise<void> {
  const response = await fetch(issuer + 'revoke', {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(7000),
    body: new URLSearchParams({ token: grant.refreshToken })
  });
  if (!response.ok) throw new Error('Firecrawl disconnection failed');
}
