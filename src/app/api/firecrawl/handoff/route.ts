import { readConnectionInput } from '@/lib/connection-input';
import { ConnectionError } from '@/lib/firecrawl-connection';
import { readHandoff, submitHandoff } from '@/lib/firecrawl-handoff';
import { studioOrigin } from '@/lib/firecrawl-oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const cookie = '__Host-faceless-research-receipt';

function reply(body: object, status = 200, receipt?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'Vary': 'Cookie'
  });
  if (receipt !== undefined) headers.set('Set-Cookie',
    cookie + '=' + receipt + '; Path=/; Max-Age=' + (receipt ? '86400' : '0') + '; Secure; HttpOnly; SameSite=Strict');
  return Response.json(body, {status, headers});
}
const invalid = () => reply({ok:false, error:'bad_request'},400);

export async function POST(request: Request) {
  let checking = false;
  try {
    if (request.method !== 'POST' || request.headers.get('origin') !== studioOrigin() ||
        (request.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin' || new URL(request.url).search) {
      return reply({ok:false, error:'origin'},403);
    }
    const input = await readConnectionInput(request);
    if (!input) return invalid();
    const proof = request.headers.get('cookie')?.split(';').map(s => s.trim())
      .find(item => item.startsWith(cookie + '='))?.slice(cookie.length + 1);
    if (input.action === 'status' && Object.keys(input).length === 1) {
      checking = true;
      return reply({ok:true, ...await readHandoff(proof)});
    }
    if (input.action !== 'submit' || typeof input.key !== 'string' || Object.keys(input).length !== 2) return invalid();
    if (proof) {
      const prior = await readHandoff(proof);
      if (prior.state !== 'idle') return reply({ok:true, ...prior});
    }
    const result = await submitHandoff(input.key);
    return reply({ok:true, ...result.status}, 200, result.receipt);
  } catch (e) {
    const code = e instanceof ConnectionError ? e.code : 'unavailable';
    if (code === 'environment') return reply({ok:true, state:'closed'});
    const error = code === 'missing' ? 'expired' : code;
    const clear = error === 'expired' || (checking && ['invalid_key','forbidden','provider'].includes(error));
    return reply({ok:false, error}, {
      expired:410, invalid_key:422, forbidden:403, limited:429, provider:502, unavailable:503
    }[error], clear ? '' : undefined);
  }
}
