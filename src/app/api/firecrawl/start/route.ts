import { isOwnerMutation } from '@/lib/firecrawl-connection';
import { beginFirecrawl } from '@/lib/firecrawl-oauth';

export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  if (!isOwnerMutation(request)) return new Response(null, { status: 403, headers });
  try {
    const flow = beginFirecrawl();
    return new Response(null, {
      status: 303, headers: { ...headers, Location: flow.location, 'Set-Cookie': flow.cookie }
    });
  } catch {
    return new Response('Firecrawl authorization is unavailable.', { status: 503, headers });
  }
}
