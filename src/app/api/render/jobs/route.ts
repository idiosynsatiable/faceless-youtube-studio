import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { AUTONOMOUS_WORKSPACE_ID, renderJobInput } from '@/lib/render-input';
import {
  getQueueProducer,
  QueueDisabledError,
  type RenderJobRequest
} from '@/lib/queue-producer';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const parsed = renderJobInput.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_input', details: parsed.error.flatten() }, { status: 400 });
  }

  if (parsed.data.userId === AUTONOMOUS_WORKSPACE_ID) {
    return NextResponse.json({ error: 'reserved_workspace' }, { status: 403 });
  }

  const job: RenderJobRequest = {
    kind: 'render',
    id: randomUUID(),
    ...parsed.data,
    enqueuedAt: new Date().toISOString()
  };

  try {
    const result = await getQueueProducer().enqueue(job);
    return NextResponse.json(
      {
        ok: true,
        job: {
          id: job.id,
          status: 'queued',
          queueKey: result.queueKey,
          enqueuedAt: job.enqueuedAt
        }
      },
      { status: 202 }
    );
  } catch (err) {
    if (err instanceof QueueDisabledError) {
      return NextResponse.json(
        { ok: false, error: 'queue_disabled', detail: err.message },
        { status: 503 }
      );
    }
    return NextResponse.json(
      { ok: false, error: 'enqueue_failed', detail: err instanceof Error ? err.message : 'unknown error' },
      { status: 502 }
    );
  }
}
