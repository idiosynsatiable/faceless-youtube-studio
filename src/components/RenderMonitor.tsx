'use client';

import { useEffect, useState } from 'react';
import type { RenderReadiness } from '@/lib/queue-producer';

const messages = {
  checking: 'Checking the render queue…',
  queue_disabled: 'Rendering is disabled. Configure Redis or use Quick Cut.',
  queue_unavailable: 'The render queue is offline. Studio will check again automatically.',
  worker_offline: 'The queue is connected. Waiting for the render worker.',
  ready: 'Queue connected · Worker online'
};

export async function checkRenderer(): Promise<RenderReadiness> {
  try {
    const result = await fetch('/api/render/ready', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    const { state } = await result.json();
    if (result.ok && state === 'ready') return 'ready';
    if (state === 'worker_offline' || state === 'queue_disabled') return state;
  } catch {
    // Temporary connection loss. Retry while Studio is open.
  }
  return 'queue_unavailable';
}

export function RenderMonitor({ onChange }: { onChange: (value: RenderReadiness) => void }) {
  const [state, setState] = useState<RenderReadiness | 'checking'>('checking');
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const next = await checkRenderer();
      if (stopped) return;
      setState(next);
      onChange(next);
      timer = setTimeout(refresh, next === 'ready' ? 20000 : 6000);
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [onChange]);

  return (
    <div role="status" className="flex items-center gap-2 text-sm text-ink-200">
      <span className={`h-2 w-2 shrink-0 rounded-full ${state === 'ready' ? 'bg-signal-400' : 'bg-accent-400'}`} />
      {messages[state]}
    </div>
  );
}
