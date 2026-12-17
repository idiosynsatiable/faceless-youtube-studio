import { config } from '@/lib/config';
import { readConnectionInput } from '@/lib/connection-input';
import { isOwnerMutation } from '@/lib/firecrawl-connection';
import { saveGoogleClient, validGoogleClient } from '@/lib/youtube-client-store';
import { validYouTubeCallback } from '@/lib/youtube-connection';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function reply(status: number, error?: string) {
  return Response.json(error ? { ok: false, error } : { ok: true }, {
    status, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }
  });
}

export async function POST(request: Request) {
  try {
    if (!isOwnerMutation(request) || new URL(request.url).search) return reply(403, 'origin');
    const input = await readConnectionInput(request);
    if (!input || Object.keys(input).sort().join(',') !== 'clientId,clientSecret,redirectUri') return reply(400, 'bad_request');
    if (!validGoogleClient(input)) return reply(422, 'invalid_client');
    if (input.redirectUri !== config.youtube.redirectUri || !validYouTubeCallback(config.appUrl, input.redirectUri)) {
      return reply(422, 'callback');
    }
    if (!config.databaseUrl.trim()) return reply(503, 'unavailable');
    if (!await saveGoogleClient(config, input)) return reply(409, 'configured');
    return reply(201);
  } catch {
    return reply(503, 'unavailable');
  }
}
