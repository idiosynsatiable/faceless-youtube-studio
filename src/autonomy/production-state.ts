import { createClient } from 'redis';
import type { Candidate, Lane, ReviewedEpisode, VerifiedResearch } from './editorial';
import type { SearchHit } from '@/lib/firecrawl-research';
import type { ResearchTopic } from './research-backlog';
import type { JobOutcome, ProductionQuality } from '@/worker/types';

export const DISCOVERY_INDEX = 'faceless:production:discovery-index:v1';
export const RESEARCH_QUEUE = 'faceless:production:research';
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
  description?: string;
  lane: Lane;
  audience: Candidate['audience'];
  score: number;
  createdAt: string;
  sources: VerifiedResearch['sources'];
  design: { images: number; clips: number };
  coverage?: ReviewedEpisode['coverage']['summary'];
  editorial?: ReviewedEpisode['editorial'];
};
type Outcome = { profile: string; absolutePath: string; width: number; height: number; durationSeconds: number };
export type ProductionActivity = {
  discoveryIndex?: number;
  latest: LatestCycle | null;
  research: Array<{
    topic: string;
    angle: string;
    lane: Lane;
    attempts: number;
    issue: ResearchTopic['issue'];
    progress: ResearchTopic['progress'];
    nextCheckAt: string | null;
    lastCheckedAt: string;
    sources: Array<Pick<SearchHit, 'url' | 'title'>>;
  }>;
  episodes: Array<EpisodeRecord & { status: string; outputs: Outcome[]; error?: string; quality?: ProductionQuality }>;
};

export function productionRedis(url: string) {
  const client = createClient({ url, socket: { connectTimeout: 4000, reconnectStrategy: false }, disableOfflineQueue: true });
  client.on('error', () => {});
  return client;
}

export async function readProductionActivity(url: string): Promise<ProductionActivity> {
  if (!url) return { latest: null, research: [], episodes: [] };
  const client = productionRedis(url);
  await client.connect();
  try {
    const [last, rows, savedResearch, cursor] = await Promise.all([
      client.get(LATEST), client.lRange(RECORDS, 0, 14), client.get(RESEARCH_QUEUE), client.get(DISCOVERY_INDEX)
    ]);
    const discoveryIndex = Number(cursor ?? 0);
    const records = rows.map((record) => JSON.parse(record) as EpisodeRecord);
    const latest = last ? JSON.parse(last) as LatestCycle : null;
    const queued = savedResearch ? JSON.parse(savedResearch) as ResearchTopic[] : [];
    const research = queued.map(({ candidate, pages, issue, attempts, progress, nextCheckAt, lastCheckedAt }) => ({
      topic: candidate.topic, angle: candidate.angle, lane: candidate.lane, issue, attempts, progress, nextCheckAt, lastCheckedAt,
      sources: pages.map(({ url, title }) => ({ url, title }))
    }));
    if (!records.length) return { latest, research, discoveryIndex, episodes: [] };
    const ids = records.map((record) => record.jobId);
    const [statuses, results] = await Promise.all([client.hmGet(STATUS, ids), client.hmGet(RESULTS, ids)]);
    return {
      latest, research, discoveryIndex,
      episodes: records.map((record, index) => {
        const result = results[index] ? JSON.parse(results[index]!) as JobOutcome : null;
        const status = statuses[index] ? JSON.parse(statuses[index]!).status : 'unavailable';
        return { ...record, status: result?.status ?? status, outputs: result?.outputs ?? [], error: result?.errorMessage, quality: result?.quality };
      })
    };
  } finally { if (client.isOpen) await client.quit(); }
}
