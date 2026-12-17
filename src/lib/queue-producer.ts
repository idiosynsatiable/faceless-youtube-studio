// Queue producer shared by render-only and YouTube publish jobs.

import type { AutonomousRenderPlan } from './render-input';
import type { PrivateUploadJob } from './autopilot-upload-input';

export type UploadAuthorization = 'user_confirmed' | 'owner_autopilot';

export interface UploadJobRequest {
  kind?: 'upload';
  id: string;
  videoProjectId: string;
  userId?: string;
  privacyStatus: 'private' | 'unlisted' | 'public';
  scheduledAt?: string;
  enqueuedAt: string;
  authorization: UploadAuthorization;
}

export interface RenderJobRequest {
  kind: 'render';
  id: string;
  userId: string;
  projectId: string;
  title: string;
  durationMinutes: number;
  shortsCount: number;
  storyboardScenes: number;
  autonomousPlan?: AutonomousRenderPlan;
  script?: string;
  shortDurationSeconds?: 15 | 30 | 45 | 60;
  style: 'cinematic' | 'cinematic-clean' | 'punchy' | 'documentary';
  enqueuedAt: string;
}

export type PipelineJobRequest = UploadJobRequest | RenderJobRequest | PrivateUploadJob;

export function isRenderJobRequest(request: PipelineJobRequest): request is RenderJobRequest {
  return request.kind === 'render';
}

export interface QueueEnqueueResult {
  enqueued: true;
  queueKey?: string;
}

export type RenderReadiness = 'ready' | 'queue_disabled' | 'queue_unavailable' | 'worker_offline';

export function workerHeartbeatKey(queueKey: string) {
  return queueKey + ':worker-heartbeat';
}

export interface QueueProducer {
  renderReadiness?(): Promise<RenderReadiness>;
  enqueue(request: PipelineJobRequest): Promise<QueueEnqueueResult>;
  close(): Promise<void>;
}

export class QueueDisabledError extends Error {
  readonly reason = 'queue_disabled' as const;
  constructor(message: string) {
    super(message);
    this.name = 'QueueDisabledError';
  }
}

export class InMemoryQueueProducer<T extends PipelineJobRequest = UploadJobRequest> implements QueueProducer {
  readonly enqueued: T[] = [];
  private closed = false;

  async enqueue(request: PipelineJobRequest): Promise<QueueEnqueueResult> {
    if (this.closed) throw new Error('producer closed');
    this.enqueued.push({ ...request } as T);
    return { enqueued: true, queueKey: 'memory:faceless:jobs:upload' };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

export function disabledQueueProducer(): QueueProducer {
  return {
    async enqueue() {
      throw new QueueDisabledError(
        'Queue is disabled. Set REDIS_URL and run the FFmpeg worker to enable rendering.'
      );
    },
    async close() {
      // no-op
    }
  };
}

// Next bundles instrumentation and routes separately in production. Keep the
// process's Redis producer visible from both bundles.
const queueRuntime = globalThis as typeof globalThis & { facelessQueueProducer?: QueueProducer };

export function setQueueProducer(producer: QueueProducer | null): void {
  queueRuntime.facelessQueueProducer = producer ?? undefined;
}

export function getQueueProducer(): QueueProducer {
  if (queueRuntime.facelessQueueProducer) return queueRuntime.facelessQueueProducer;
  return disabledQueueProducer();
}
