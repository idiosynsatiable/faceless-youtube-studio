import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createFirecrawlResearch, type SearchHit } from '@/lib/firecrawl-research';
import { config, type RuntimeConfig } from '@/lib/config';
import { requestJson } from '@/lib/openai-json';
import { generateEditorialImage } from '@/lib/openai-media';
import { animateEditorialImage } from '@/lib/runway-video';
import { fetchMostPopularVideos } from '@/lib/youtube-trends';
import { runCompliance } from '@/lib/compliance-engine';
import type { RenderJobRequest } from '@/lib/queue-producer';
import { AUTONOMOUS_WORKSPACE_ID, renderQueueInput } from '@/lib/render-input';
import {
  LANES, DEFAULT_INTERESTS, corroborate, draftEpisode, proposeCandidates, rankCandidates,
  type Candidate, type DemandVideo, type EditorialModel, type Episode, type Lane, type Signal, type VerifiedResearch
} from './editorial';
import { productionRedis, type EpisodeRecord, type LatestCycle, RECORDS, LATEST, LOCK, ATTEMPTS, QUEUE, STATUS } from './production-state';

const HOUR = 3_600_000;
const LEASE_TIME = 45 * 60_000;
const REVIEW_WINDOW = 21 * 24 * HOUR;

const enqueueScript = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[2], ARGV[2], ARGV[3])
redis.call('RPUSH', KEYS[3], ARGV[4])
redis.call('LPUSH', KEYS[4], ARGV[5])
redis.call('LTRIM', KEYS[4], 0, 59)
redis.call('SET', KEYS[5], ARGV[6])
return 1
`;
const releaseScript = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

type LatestCycle = {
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
type Search = (query: string, options: { region: string; evidence?: boolean }) => Promise<SearchHit[]>;
export type ProductionDependencies = {
  options: RuntimeConfig;
  search?: Search;
  ask?: EditorialModel;
  demand?: () => Promise<DemandVideo[]>;
  image?: (prompt: string) => Promise<Buffer>;
  animate?: (image: Buffer, concept: string) => Promise<Buffer>;
  inputRoot?: string;
};

function notesFor(candidate: Candidate, episode: Episode, research: VerifiedResearch) {
  return [
    episode.title, '', episode.description, '',
    'Synthetic narration and original illustrative visuals were used. Visuals are not footage of the events discussed.',
    `Editorial lane · ${LANES[candidate.lane].label}`,
    `Proposed audience · ${candidate.audience.replace('_', ' ')}. Review the audience designation before any upload.`,
    `Why this topic · ${candidate.angle}`,
    '', 'Sources', ...research.sources.map((source) => `${source.id} · ${source.title}\n${source.url}`),
    '', 'Claim references', ...research.claims.map((claim) => `${claim.id} [${claim.sourceId}] ${claim.claim}`),
    '', 'Scene plan', ...episode.scenes.map((scene, index) => `${index + 1}. ${scene.heading} · ${scene.claimIds.join(', ')}`)
  ].join('\n');
}

async function writeEpisodeArtwork(
  dir: string, scenes: Episode['scenes'], dependencies: ProductionDependencies
): Promise<EpisodeRecord['design']> {
  const { options } = dependencies;
  const image = dependencies.image ?? generateEditorialImage;
  const animate = dependencies.animate ?? ((value, concept) => animateEditorialImage(options.production.runwayKey, value, concept));
  const design = { images: 0, clips: 0 };
  if (options.production.design !== 'images') return design;
  let clipAttempts = 0;
  for (const [index, scene] of scenes.entries()) {
    const file = path.join(dir, `shot-${String(index + 1).padStart(2, '0')}`);
    let artwork: Buffer;
    try {
      artwork = await image(`Original diagram or stylized illustration for this scene: ${scene.visual}. Centered main subject, no people, no recognizable characters, no logos or text. Never resemble a photo of a real news event.`);
      if (!artwork.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || artwork.length > 12_000_000) continue;
      await fs.writeFile(`${file}.png`, artwork);
      design.images++;
    } catch {
      // Missing artwork is replaced with an original motion card during rendering.
      continue;
    }
    if (!options.production.runwayKey || clipAttempts >= options.production.maxVideoClips || scene.motion === 'still') continue;
    clipAttempts++;
    try {
      const clip = await animate(artwork, scene.visual);
      if (clip.length < 12 || clip.toString('ascii', 4, 8) !== 'ftyp') continue;
      await fs.writeFile(`${file}.mp4`, clip);
      design.clips++;
    } catch {
      // Keep the already verified illustration when the optional video provider fails.
    }
  }
  return design;
}

export async function runProductionTick(dependencies: ProductionDependencies = { options: config }): Promise<LatestCycle> {
  const { options } = dependencies;
  const { firecrawlKey, youtubeDataKey, region, voice } = options.production;
  const at = new Date().toISOString();
  if (!options.autonomy.enabled) return { status: 'disabled', at, reason: 'Autonomous production is disabled.' };
  if (!firecrawlKey || !options.ai.enabled || !options.redisUrl) {
    return { status: 'skipped', at, reason: 'Firecrawl, OpenAI and Redis are required for research-driven production.' };
  }
  const client = productionRedis(options.redisUrl);
  await client.connect();
  const token = randomUUID();
  const search = dependencies.search ?? createFirecrawlResearch(firecrawlKey);
  const ask = dependencies.ask ?? ((prompt) => requestJson(prompt));
  const demand = dependencies.demand ?? (async () => youtubeDataKey
    ? (await fetchMostPopularVideos('', region, 25, fetch, youtubeDataKey))
        .map(({ id, title, viewCount, publishedAt }) => ({ id, title, viewCount, publishedAt }))
    : []);
  const interests = options.production.interests || DEFAULT_INTERESTS.join(', ');
  const cadence = options.autonomy.minHoursBetweenUploads * HOUR;
  const inputRoot = dependencies.inputRoot ??
    (process.env.WORKER_INPUT_ALLOWLIST ?? '/var/lib/faceless-studio/inputs').split(',')[0].trim();
  let locked = false;

  async function save(status: LatestCycle['status'], reason: string): Promise<LatestCycle> {
    const result = { status, reason, at };
    await client.set(LATEST, JSON.stringify(result));
    return result;
  }

  try {
    locked = (await client.set(LOCK, token, { NX: true, PX: LEASE_TIME })) === 'OK';
    if (!locked) return { status: 'skipped', at, reason: 'Another production cycle is already running.' };

    const current = Date.parse(at);
    const [rows, attempts] = await Promise.all([client.lRange(RECORDS, 0, 59), client.lRange(ATTEMPTS, 0, 7)]);
    const recent = rows.map((row) => JSON.parse(row) as EpisodeRecord);
    if (recent[0]) {
      const previous = await client.hGet(STATUS, recent[0].jobId);
      const state = previous && JSON.parse(previous).status;
      if (state === 'queued' || state === 'running') return save('skipped', 'The previous episode is still queued or rendering.');
    }
    const recentAttempts = attempts.map(Number).filter(Number.isFinite);
    if (recentAttempts.filter((time) => current - time < 24 * HOUR).length >= options.autonomy.maxUploadsPerDay) {
      return save('skipped', 'The rolling daily production budget is reached.');
    }
    if (recentAttempts[0] !== undefined && current - recentAttempts[0] < cadence) {
      return save('skipped', 'The minimum gap between production attempts is active.');
    }
    const searches = Object.keys(LANES) as Lane[];
    const [sources, videos] = await Promise.all([
      Promise.allSettled(searches.map((lane) => search(LANES[lane].query(interests), { region }))),
      demand().catch(() => [])
    ]);
    const signals: Signal[] = sources.flatMap((result, index) => result.status === 'fulfilled'
      ? result.value.map((hit, item) => ({ ...hit, id: `S${index + 1}-${item + 1}`, lane: searches[index] }))
      : []);
    if (!signals.length) return save('skipped', 'Firecrawl returned no usable discovery results.');
    const seen = recent.filter((record) => current - Date.parse(record.createdAt) < REVIEW_WINDOW).map((record) => record.topic);
    const raw = await proposeCandidates(ask, signals, videos, interests, seen);
    const ranked = rankCandidates(raw, signals, videos, seen)
      .filter((candidate) => candidate.score >= options.autonomy.minOpportunityScore);
    if (!ranked.length) return save('skipped', 'No new topic passed the evidence and audience-interest threshold.');
    // Prefer a second editorial lane when its candidate is within five points of the leader.
    const lastLane = recent[0]?.lane;
    const preferred = ranked.findIndex((candidate) => candidate.lane !== lastLane && ranked[0].score - candidate.score <= 5);
    if (preferred > 0) ranked.unshift(...ranked.splice(preferred, 1));

    for (const candidate of ranked.slice(0, 2)) {
      const query = `"${candidate.topic.replace(/["\\\n]/g, ' ')}" ${candidate.angle.replace(/https?:\/\/\S+/g, '').slice(0, 160)}`;
      const evidence = await corroborate(ask, candidate, await search(query, { region, evidence: true }), options.autonomy.minSourceCount);
      if (!evidence) continue;
      const episode = await draftEpisode(ask, candidate, evidence, Math.min(10, options.autonomy.maxVisuals));
      if (!episode) continue;
      const script = episode.scenes.map((scene) => scene.narration).join('\n\n');
      const compliance = runCompliance({
        scriptText: script, metadata: { title: episode.title, description: episode.description, tags: [] },
        flags: { hasAffiliateLinks: false, hasSponsor: false, aiGeneratedContent: true, thirdPartyFootage: false }
      });
      if (!compliance.passed) continue;
      const id = randomUUID();
      const dir = path.join(inputRoot, AUTONOMOUS_WORKSPACE_ID, id);
      const job: RenderJobRequest = {
        id, projectId: id, userId: AUTONOMOUS_WORKSPACE_ID, kind: 'render', title: episode.title, script, durationMinutes: 2,
        storyboardScenes: episode.scenes.length, shortsCount: Math.min(episode.shorts.length, options.autonomy.shortsPerVideo),
        shortDurationSeconds: 30, style: candidate.lane === 'family' ? 'punchy' : candidate.lane === 'news' ? 'documentary' : 'cinematic-clean',
        autonomousPlan: {
          voice, thumbnailText: episode.thumbnailText, shorts: episode.shorts,
          scenes: episode.scenes.map(({ heading, narration, motion }) => ({ heading, narration, motion })),
          notes: notesFor(candidate, episode, evidence)
        },
        enqueuedAt: at
      };
      renderQueueInput.parse(job);
      await client.multi().lPush(ATTEMPTS, String(Date.now())).lTrim(ATTEMPTS, 0, 7).exec();
      await fs.mkdir(dir, { recursive: true });
      const design = await writeEpisodeArtwork(dir, episode.scenes, dependencies);
      const record: EpisodeRecord = {
        jobId: id, topic: candidate.topic, title: episode.title, lane: candidate.lane, audience: candidate.audience,
        score: candidate.score, createdAt: at, sources: evidence.sources, design
      };
      const result: LatestCycle = { status: 'queued', at, topic: candidate.topic, projectId: id, opportunityScore: candidate.score };
      const accepted = await client.eval(enqueueScript, {
        keys: [LOCK, STATUS, QUEUE, RECORDS, LATEST],
        arguments: [token, id, JSON.stringify({ jobId: id, status: 'queued', kind: 'render', updatedAt: at }),
          JSON.stringify(job), JSON.stringify(record), JSON.stringify(result)]
      });
      if (accepted !== 1) {
        await fs.rm(dir, { recursive: true, force: true });
        return save('skipped', 'The production lease expired before queueing.');
      }
      return result;
    }
    return save('skipped', 'No topic had enough corroborated facts for a reviewed episode.');
  } catch (error) {
    return save('failed', error instanceof Error ? error.message.slice(0, 240) : 'The production cycle failed.');
  } finally {
    if (locked) await client.eval(releaseScript, { keys: [LOCK], arguments: [token] }).catch(() => undefined);
    if (client.isOpen) await client.quit().catch(() => undefined);
  }
}
