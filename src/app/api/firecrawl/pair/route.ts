import { readConnectionInput } from '@/lib/connection-input';
import { ConnectionError, pairFirecrawl } from '@/lib/firecrawl-connection';
import { studioOrigin } from '@/lib/firecrawl-oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'
  } });
}
const invalid = () => reply({ ok: false, error: 'bad_request' }, 400);
const denied = () => reply({ ok: false, error: 'approval_required' }, 403);

export async function POST(request: Request) {
  try {
    if (request.method !== 'POST' || request.headers.get('origin') !== studioOrigin() ||
        (request.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin' ||
        new URL(request.url).search) return denied();
    const input = await readConnectionInput(request);
    if (!input || typeof input.device !== 'string' || !/^[a-f0-9]{64}$/.test(input.device) ||
        ('key' in input && typeof input.key !== 'string') ||
        Object.keys(input).some(k => !['device', 'key'].includes(k))) return invalid();
    const result = await pairFirecrawl(input.device, typeof input.key === 'string' ? input.key : undefined);
    if (!result) return denied();
    if ('closed' in result) return reply({ ok: false, error: 'closed' }, 409);
    return reply({ ok: true, ...result });
  } catch (e) {
    const code = e instanceof ConnectionError ? e.code : 'unavailable';
    const error = code === 'environment' || code === 'missing' ? 'closed' : code;
    return reply({ ok: false, error }, {
      invalid_key: 422, forbidden: 403, provider: 502, limited: 429, closed: 409, unavailable: 503
    }[error]);
  }
}
