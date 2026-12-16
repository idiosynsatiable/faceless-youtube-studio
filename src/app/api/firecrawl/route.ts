import {
  checkFirecrawl, connectKey, ConnectionError, disconnectFirecrawl,
  firecrawlStatus, isOwnerMutation, isOwnerRequest
} from '@/lib/firecrawl-connection';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const respond = (body: object, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
});
const badInput = () => respond({ ok: false, error: 'bad_request' }, 400);

export async function GET(request: Request) {
  if (!isOwnerRequest(request)) return respond({ ok: false, error: 'unauthorized' }, 401);
  return respond({ ok: true, connection: await firecrawlStatus() });
}

export async function POST(request: Request) {
  if (!isOwnerMutation(request)) return respond({ ok: false, error: 'unauthorized' }, 403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || Number(request.headers.get('content-length')) > 2048 || !request.body) return badInput();
  const reader = request.body.getReader();
  let input;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let total = 0, body = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 2048) {
        await reader.cancel();
        return badInput();
      }
      body += decoder.decode(value, { stream: true });
    }
    input = JSON.parse(body + decoder.decode());
  } catch { return badInput(); }
  try {
    let connection;
    if (input?.action === 'save' && typeof input.key === 'string') connection = await connectKey(input.key);
    else if (input?.action === 'check') connection = await checkFirecrawl();
    else if (input?.action === 'disconnect') connection = await disconnectFirecrawl();
    else return badInput();
    return respond({ ok: true, connection });
  } catch (e) {
    const error = e instanceof ConnectionError ? e.code : 'unavailable';
    return respond({ ok: false, error }, {
      invalid_key: 422, forbidden: 403, provider: 502, limited: 429,
      environment: 409, unavailable: 503, missing: 404
    }[error]);
  }
}
