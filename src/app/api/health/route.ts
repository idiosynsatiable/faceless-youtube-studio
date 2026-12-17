import { NextResponse } from 'next/server';
import { getQueueProducer } from '@/lib/queue-producer';
import { config } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  // Quick Cut checks only the service identity and heartbeat on request.
  // No scripts, session cookies or credentials cross between origins here.
  if (request && new URL(request.url).searchParams.get('check') === 'quick-cut') {
    const active = (process.env.STUDIO_ACCESS_PASSWORD?.length ?? 0) >= 16;
    const worker = active && (await getQueueProducer().renderReadiness?.().catch(() => undefined)) === 'ready';
    return NextResponse.json({ service: 'faceless-youtube-studio', active, worker }, {
      headers: {
        'Access-Control-Allow-Origin': 'https://faceless-studio.idiosynsatiable.chatgpt.site',
        'Cache-Control': 'no-store'
      }
    });
  }
  return NextResponse.json({
    ok: true,
    service: 'faceless-youtube-studio',
    version: '1.0.0',
    integrations: {
      stripe: config.stripe.enabled ? 'configured' : 'disabled_safe_mode',
      youtube: config.youtube.enabled ? 'configured' : 'disabled_safe_mode',
      ai: config.ai.enabled ? 'configured' : 'rule_based_only'
    },
    timestamp: new Date().toISOString()
  });
}
