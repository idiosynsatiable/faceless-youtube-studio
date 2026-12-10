import { createClient } from 'redis';
import type { Candidate, Lane, VerifiedResearch } from './editorial';

export const RECORDS = 'faceless:production:episodes';
export const LATEST = 'faceless:production:latest';
export const LOCK = 'faceless:production:lease';
export const ATTEMPTS = 'faceless:production:asset-attempts';
export const QUEUE = 'faceless:jobs:upload';
export const STATUS = 'faceless:jobs:status';
export const RESULTS = 'faceless:jobs:result';

export type LatestCycle = {
  status: 'disabled' | 'skipped' | 'queued' | 'failed';
  reason?: string;
  at: string;
  topic?: string;
  projectId?: string;
  opportunityScore?: number;
};
export type EpisodeRecord = {
  jobId: string;
  topic: string;
  title: string;
  lane: Lane;
  audience: Candidate['audience'];
  score: number;
  createdAt: string;
  sources: VerifiedResearch['sources'];
  design: { images: number; clips: number };
};
type Outcome = { profile: string; absolutePath: string; width: number; height: number; durationSeconds: number };
export type ProductionActivity = {
  latest: LatestCycle | null;
  episodes: Array<EpisodeRecord & { status: string; outputs: Outcome[]; error?: string }>;
};

export function productionRedis(url: string) {
  const client = createClient({ url, socket: { connectTimeout: 4000, reconnectStrategy: false }, disableOfflineQueue: true });
  client.on('error', () => {});
  return client;
}

export async function readProductionActivity(url: string): Promise<ProductionActivity> {
  if (!url) return { latest: null, episodes: [] };
  const client = productionRedis(url);
  await client.connect();
  try {
    const [last, rows] = await Promise.all([client.get(LATEST), client.lRange(RECORDS, 0, 14)]);
    const records = rows.map((record) => JSON.parse(record) as EpisodeRecord);
    if (!records.length) return { latest: last ? JSON.parse(last) : null, episodes: [] };
    const ids = records.map((record) => record.jobId);
    const [statuses, results] = await Promise.all([client.hmGet(STATUS, ids), client.hmGet(RESULTS, ids)]);
    return {
      latest: last ? JSON.parse(last) : null,
      episodes: records.map((record, index) => {
        const result = results[index] ? JSON.parse(results[index]!) : null;
        const status = statuses[index] ? JSON.parse(statuses[index]!).status : 'unavailable';
        return { ...record, status: result?.status ?? status, outputs: result?.outputs ?? [], error: result?.errorMessage };
      })
    };
  } finally { if (client.isOpen) await client.quit(); }
}
