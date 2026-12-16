import { readConnectionInput } from '@/lib/connection-input';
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
  const input = await readConnectionInput(request);
  if (!input) return badInput();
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
