import { NextResponse } from 'next/server';
import { getQueueProducer } from '@/lib/queue-producer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Private serving readiness, separate from the public web liveness probe.
export async function GET() {
  const producer = getQueueProducer();
  const state = await producer.renderReadiness?.() ?? 'queue_disabled';
  return NextResponse.json({ state }, {
    status: state === 'ready' ? 200 : 503,
    headers: { 'Cache-Control': 'private, no-store' }
  });
}
