import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readConnectionInput } from '@/lib/connection-input';
import { saveStudioOpenAIKey, studioOpenAIConfigured } from '@/lib/openai-connection';
import { config } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const cookie = '__Host-faceless-openai-setup';
function response(data: object, status = 200, session?: string) {
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
    'Vary': 'Cookie', 'X-Content-Type-Options': 'nosniff' });
  if (session !== undefined) headers.set('Set-Cookie', cookie + '=' + session +
    '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + (session ? 1800 : 0));
  return Response.json(data, { status, headers });
}
const fail = (error: string, status: number) => response({ok:false, error},status);
const digest = (session: string) => createHash('sha256').update('faceless:openai:setup:v1:' + session).digest('hex');

// An operator authorizes only the displayed hash, never the browser's secret.
// This has no authority over other settings, uploads, or existing keys.
function approved(session: string) {
  const parts = (process.env.OPENAI_PAIR_APPROVAL || '').match(/^([a-f0-9]{64}):(\d{13})$/);
  if (!parts) return false;
  const remaining = Number(parts[2]) - Date.now();
  return remaining > 15_000 && remaining <= 20 * 60_000 &&
    timingSafeEqual(Buffer.from(parts[1]), Buffer.from(digest(session)));
}

export async function POST(request: Request) {
  try {
    const origin = new URL(config.appUrl);
    if (request.method !== 'POST' || origin.protocol !== 'https:' || new URL(request.url).search ||
        request.headers.get('origin') !== origin.origin || request.headers.get('sec-fetch-site') !== 'same-origin' ||
        (process.env.STUDIO_ACCESS_PASSWORD?.length ?? 0) < 16) return fail('denied',403);
    const proof = request.headers.get('cookie')?.split(';').map(s=>s.trim())
      .find(item=>item.startsWith(cookie + '='))?.slice(cookie.length + 1);
    const input = await readConnectionInput(request);
    if (!input) return fail('invalid',400);
    if (input.action === 'check' && Object.keys(input).length === 1) {
      const session = proof && /^[a-f0-9]{64}$/.test(proof) ? proof : randomBytes(32).toString('hex');
      if (!approved(session)) return response({ok:true, state:'waiting', id:digest(session)},200,session);
      return response({ok:true, state:await studioOpenAIConfigured() ? 'occupied' : 'ready'});
    }
    if (input.action !== 'save' || typeof input.key !== 'string' || Object.keys(input).length !== 2)
      return fail('invalid',400);
    if (!proof || !/^[a-f0-9]{64}$/.test(proof) || !approved(proof)) return fail('denied',403);
    const result = await saveStudioOpenAIKey(input.key);
    if (result === 'saved') return response({ ok:true, state:'saved' },201,'');
    return fail(result,result === 'occupied' ? 409 : result === 'invalid' ? 422 : 503);
  } catch { return fail('unavailable',503); }
}
