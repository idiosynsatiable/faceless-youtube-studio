import { connectOAuth, isOwnerRequest } from '@/lib/firecrawl-connection';
import { clearFlowCookie, exchangeFirecrawl, studioOrigin } from '@/lib/firecrawl-oauth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const headers = {
    'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
    'Set-Cookie': clearFlowCookie
  };
  if (!isOwnerRequest(request)) return new Response(null, { status: 403, headers });
  let origin: string;
  try {
    origin = studioOrigin();
  } catch {
    return new Response(null, { status: 503, headers });
  }
  let result: 'failed' | 'connected' | 'cancelled' = 'failed';
  try {
    const grant = await exchangeFirecrawl(request);
    if (grant) {
      await connectOAuth(grant);
      result = 'connected';
    } else {
      result = 'cancelled';
    }
  } catch {
    // Never relay tokens, codes, provider errors, or the incoming URL.
  }
  return new Response(null, {
    status: 303, headers: { ...headers, Location: origin + '/settings/firecrawl?result=' + result }
  });
}
