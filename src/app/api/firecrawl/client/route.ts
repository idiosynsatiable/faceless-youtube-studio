import { firecrawlMetadata } from '@/lib/firecrawl-oauth';

export const dynamic = 'force-dynamic';

export function GET() {
  try {
    return Response.json(firecrawlMetadata(), {
      headers: { 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' }
    });
  } catch {
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
