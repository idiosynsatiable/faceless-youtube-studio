// Redis-backed queue producer bootstrap for both render and publish jobs.

import { QueueDisabledError, setQueueProducer, workerHeartbeatKey, type PipelineJobRequest, type QueueProducer } from '@/lib/queue-producer';

export interface RedisBootstrapResult {
  ok: boolean;
  reason?:
    | 'no_redis_url'
    | 'already_initialized'
    | 'redis_package_missing'
    | 'connect_failed'
    | 'initialized';
  message?: string;
}

let initialized = false;
let activeProducer: QueueProducer | null = null;

const DEFAULT_QUEUE_KEY = 'faceless:jobs:upload';
const STATUS_KEY = 'faceless:jobs:status';

export async function initializeRedisQueueProducer(
  redisUrl: string | undefined = process.env.REDIS_URL,
  queueKey: string = DEFAULT_QUEUE_KEY
): Promise<RedisBootstrapResult> {
  if (!redisUrl) {
    return { ok: false, reason: 'no_redis_url', message: 'REDIS_URL is not set; queue stays disabled.' };
  }
  if (initialized) {
    return { ok: true, reason: 'already_initialized' };
  }

  let redisModule: typeof import('redis');
  try {
    redisModule = await import('redis');
  } catch {
    return {
      ok: false,
      reason: 'redis_package_missing',
      message: '`redis` npm package is not installed. Install redis@4.7.0 to enable rendering.'
    };
  }

  // A bounded, single-flight reconnect on demand also covers Redis being down at boot.
  // Don't buffer or replay a publish command when its acknowledgement is uncertain.
  const client = redisModule.createClient({
    url: redisUrl, disableOfflineQueue: true,
    socket: { connectTimeout: 2500, reconnectStrategy: false }
  });
  client.on('error', (err: Error) => {
    console.error('[redis-bootstrap] client error:', err.message);
  });

  let connecting: Promise<void> | undefined;
  let closed = false;
  let probe: Promise<number> | undefined;
  async function connect() {
    if (closed) throw new Error('producer closed');
    if (client.isReady) return;
    connecting ??= client.connect().then(() => undefined).finally(() => { connecting = undefined; });
    await connecting;
    if (closed || !client.isReady) throw new Error('producer unavailable');
  }

  const producer: QueueProducer = {
    async renderReadiness() {
      try {
        await connect();
        const key = workerHeartbeatKey(queueKey);
        // Redis 4 keeps abort handlers after commands resolve. Bound the wait
        // outside the client and share one pending read across all callers.
        probe ??= client.exists(key).finally(() => { probe = undefined; });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const online = await Promise.race([
            probe, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2000); })
          ]);
          if (online === null) return 'queue_unavailable';
          return online ? 'ready' : 'worker_offline';
        } finally {
          clearTimeout(timer);
        }
      } catch {
        return 'queue_unavailable';
      }
    },
    async enqueue(request: PipelineJobRequest) {
      try {
        await connect();
      } catch {
        throw new QueueDisabledError('The render queue is offline. Try again when it reconnects.');
      }
      await client.multi().hSet(
        STATUS_KEY,
        request.id,
        JSON.stringify({ status: 'queued', jobId: request.id, kind: request.kind ?? 'upload', updatedAt: new Date().toISOString() })
      ).rPush(queueKey, JSON.stringify(request)).exec();
      return { enqueued: true, queueKey };
    },
    async close() {
      closed = true;
      try {
        if (client.isOpen) await client.disconnect();
      } catch {
        // process is shutting down
      }
    }
  };

  setQueueProducer(producer);
  activeProducer = producer;
  initialized = true;
  try {
    await connect();
  } catch {
    return { ok: false, reason: 'connect_failed', message: 'Redis is offline. The producer will reconnect on demand.' };
  }
  return { ok: true, reason: 'initialized', message: `connected to Redis, queueKey=${queueKey}` };
}

export async function shutdownRedisQueueProducer(): Promise<void> {
  if (activeProducer) {
    await activeProducer.close();
    activeProducer = null;
  }
  setQueueProducer(null);
  initialized = false;
}
