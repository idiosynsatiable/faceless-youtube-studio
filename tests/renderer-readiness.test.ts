import { describe, expect, it, vi } from 'vitest';
import { getQueueProducer, setQueueProducer } from '@/lib/queue-producer';
import { initializeRedisQueueProducer, shutdownRedisQueueProducer } from '@/queue/redis-bootstrap';
import { GET } from '@/app/api/render/ready/route';

describe('renderer readiness', () => {
  it('reports a disabled producer separately from a live worker', async () => {
    setQueueProducer(null);
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ state: 'queue_disabled' });
  });

  it('recovers after startup failure and later Redis outages without duplicating jobs', async () => {
    const transaction = { hSet: vi.fn().mockReturnThis(), rPush: vi.fn().mockReturnThis(), exec: vi.fn() };
    let offline = true;
    const client = {
      isReady: false, isOpen: false, on: vi.fn(),
      connect: vi.fn(async () => {
        if (offline) throw new Error('connection refused');
        client.isReady = client.isOpen = true;
      }),
      disconnect: vi.fn(), multi: vi.fn(() => transaction), exists: vi.fn().mockResolvedValue(0)
    };
    vi.doMock('redis', () => ({ createClient: () => client }));
    try {
      const result = await initializeRedisQueueProducer('redis://localhost');
      expect(result.reason).toBe('connect_failed');
      expect(await (await GET()).json()).toEqual({ state: 'queue_unavailable' });
      offline = false;
      expect(await (await GET()).json()).toEqual({ state: 'worker_offline' });
      client.exists.mockResolvedValue(1);
      expect((await GET()).status).toBe(200);
      const producer = getQueueProducer();
      const job = { id: 'test', videoProjectId: 'example', privacyStatus: 'private' as const,
        authorization: 'user_confirmed' as const, enqueuedAt: new Date().toISOString() };
      offline = true;
      client.isReady = client.isOpen = false;
      await expect(producer.enqueue(job)).rejects.toMatchObject({ reason: 'queue_disabled' });
      expect(transaction.exec).not.toHaveBeenCalled();
      offline = false;
      client.connect.mockClear();
      await Promise.all([producer.enqueue(job), GET(), GET()]);
      expect(client.connect).toHaveBeenCalledTimes(1);
      expect(transaction.exec).toHaveBeenCalledTimes(1);
      expect(transaction.rPush).toHaveBeenCalledWith('faceless:jobs:upload', JSON.stringify(job));
    } finally {
      await shutdownRedisQueueProducer();
      vi.doUnmock('redis');
    }
  });
});
