import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createFirecrawlResearch, type SearchHit } from '@/lib/firecrawl-research';
import { config, type RuntimeConfig } from '@/lib/config';
import { firecrawlCredential } from '@/lib/firecrawl-connection';
import { requestJson } from '@/lib/openai-json';
import { generateEditorialImage } from '@/lib/openai-media';
import { animateEditorialImage } from '@/lib/runway-video';
import { fetchMostPopularVideos } from '@/lib/youtube-trends';
import { runCompliance } from '@/lib/compliance-engine';
import type { RenderJobRequest } from '@/lib/queue-producer';
import { AUTONOMOUS_WORKSPACE_ID, renderQueueInput } from '@/lib/render-input';
import {
  LANES, EMPTY_EVIDENCE, corroborate, draftEpisode, proposeCandidates, rankCandidates,
  type Candidate, type DemandVideo, type EditorialModel, type Episode, type Lane, type Signal, type VerifiedResearch
} from './editorial';
import { discoveryPlan } from './topic-guide';
import { DISCOVERY_INDEX, productionRedis, type EpisodeRecord, type LatestCycle, RECORDS, LATEST, LOCK, ATTEMPTS, QUEUE, STATUS, RESEARCH_QUEUE } from './production-state';
import { activeResearch, recordResearch, researchKey, researchQuery, researchTargets, saveResearchTopic, type ResearchTopic } from './research-backlog';
import { mergeResearchSources } from './research-sources';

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
redis.call('SET', KEYS[6], ARGV[7])
return 1
`;
const updateUnderLeaseScript = "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET', KEYS[2], ARGV[2]) return 1";
const releaseScript = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

type Search = (query: string, options: { region: string; evidence?: boolean }) => Promise<SearchHit[]>;
export type ProductionDependencies = {
  options: RuntimeConfig;
  search?: Search;
  ask?: EditorialModel;
  demand?: () => Promise<DemandVideo[]>;
  image?: (prompt: string) => Promise<Buffer>;
  animate?: (image: Buffer, concept: string) => Promise<Buffer>;
  inputRoot?: string;
  now?: () => Date;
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

export async function runProductionTick(input?: ProductionDependencies): Promise<LatestCycle> {
  const dependencies: ProductionDependencies = input ?? { options: config };
  const { options } = dependencies;
  const { youtubeDataKey, region, voice } = options.production;
  const now = dependencies.now?.() ?? new Date();
  const at = now.toISOString();
  if (!options.autonomy.enabled) return { status: 'disabled', at, reason: 'Autonomous production is disabled.' };
  // Pull the current grant at the start of each live run. Dependency-injected
  // runs never consult production credentials.
  let firecrawlKey = options.production.firecrawlKey;
  if (!input && !firecrawlKey && options.ai.enabled && options.redisUrl) {
    firecrawlKey = await firecrawlCredential().catch(() => '');
  }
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
  const cadence = options.autonomy.minHoursBetweenUploads * HOUR;
  const inputRoot = dependencies.inputRoot ??
    (process.env.WORKER_INPUT_ALLOWLIST ?? '/var/lib/faceless-studio/inputs').split(',')[0].trim();
  let locked = false;
  let research: ResearchTopic[] = [];

  async function persistResearch(topics: ResearchTopic[]) {
    const accepted = await client.eval(updateUnderLeaseScript, {
      keys: [LOCK, RESEARCH_QUEUE], arguments: [token, JSON.stringify(topics)]
    });
    if (accepted !== 1) throw new Error('The production lease expired while saving the research queue.');
    research = topics;
  }

  async function save(status: LatestCycle['status'], reason: string): Promise<LatestCycle> {
    const result = { status, reason, at };
    await client.eval(updateUnderLeaseScript, {
      keys: [LOCK, LATEST], arguments: [token, JSON.stringify(result)]
    });
    return result;
  }

  try {
    locked = (await client.set(LOCK, token, { NX: true, PX: LEASE_TIME })) === 'OK';
    if (!locked) return { status: 'skipped', at, reason: 'Another production cycle is already running.' };

    const current = now.getTime();
    const [rows, attempts, savedResearch] = await Promise.all([
      client.lRange(RECORDS, 0, 59), client.lRange(ATTEMPTS, 0, 7), client.get(RESEARCH_QUEUE)
    ]);
    const recent = rows.map((row) => JSON.parse(row) as EpisodeRecord);
    const seen = recent.filter((record) => current - Date.parse(record.createdAt) < REVIEW_WINDOW).map((record) => record.topic);
    const savedTopics = savedResearch ? JSON.parse(savedResearch) as ResearchTopic[] : [];
    research = activeResearch(savedTopics, current, seen);
    if (research.length !== savedTopics.length) await persistResearch(research);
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
    // Rotate only on actual discovery attempts. The lease guards parallel workers.
    const index = await client.incr(DISCOVERY_INDEX) - 1;
    const { focus, profile: interests, outside } = discoveryPlan(index, options.production.interests);
    const searches = Object.keys(LANES) as Lane[];
    const queries: Record<Lane,string> = {
      interests: focus.query,
      news: index % 2 === 0 ? outside : LANES.news.query(),
      social: index % 2 === 0 ? LANES.social.query() : outside,
      family: LANES.family.query()
    };
    const [sources, videos] = await Promise.all([
      Promise.allSettled(searches.map((lane) => search(queries[lane], { region }))),
      demand().catch(() => [])
    ]);
    const signals: Signal[] = sources.flatMap((result, index) => result.status === 'fulfilled'
      ? result.value.map((hit, item) => ({ ...hit, id: `S${index + 1}-${item + 1}`, lane: searches[index] }))
      : []);
    const ranked = signals.length ? rankCandidates(
      await proposeCandidates(ask, signals, videos, interests, seen).catch(() => ({ candidates: [] })), signals, videos, seen
    ).filter((candidate) => candidate.score >= options.autonomy.minOpportunityScore) : [];
    const lastLane = recent[0]?.lane;
    const preferred = ranked.findIndex((candidate) => candidate.lane !== lastLane && ranked[0].score - candidate.score <= 5);
    if (preferred > 0) ranked.unshift(...ranked.splice(preferred, 1));
    const targets = researchTargets(ranked, research, current);
    if (!targets.length) {
      if (research.some((topic) => topic.nextCheckAt)) return save('skipped', 'Saved topics are waiting for their next research pass.');
      return save('skipped', signals.length
        ? 'No new topic passed the audience-interest threshold.' : 'Firecrawl returned no usable discovery results.');
    }
    for (const candidate of targets) {
      const key = researchKey(candidate);
      const prior = research.find((topic) => researchKey(topic.candidate) === key);
      let pages = prior?.pages ?? [];
      let progress = prior?.progress ?? EMPTY_EVIDENCE;
      async function defer(issue: ResearchTopic['issue']) {
        const deferred = recordResearch(candidate, prior, issue, progress, pages, now, options.autonomy.intervalMinutes);
        await persistResearch(saveResearchTopic(research, deferred));
      }

      const fresh = await search(researchQuery(candidate, prior), { region, evidence: true }).catch(() => null);
      if (fresh === null) {
        await defer('provider_unavailable');
        continue;
      }
      pages = mergeResearchSources(pages, fresh);
      const assessment = await corroborate(ask, candidate, pages, options.autonomy.minSourceCount).catch(() => null);
      if (assessment === null) {
        progress = { ...progress, publishers: new Set(pages.map((page) => page.publisher)).size };
        await defer('provider_unavailable');
        continue;
      }
      progress = assessment.progress;
      const evidence = assessment.verified;
      if (!evidence) {
        await defer(progress.publishers < options.autonomy.minSourceCount ? 'insufficient_publications' : 'insufficient_claim_support');
        continue;
      }
      const reviewed = await draftEpisode(ask, candidate, evidence, Math.min(10, options.autonomy.maxVisuals), options.autonomy.minSourceCount).catch(() => null);
      if (!reviewed) {
        await defer(reviewed === null ? 'provider_unavailable' : 'editorial_review');
        continue;
      }
      const { episode, editorial, coverage } = reviewed;
      const script = episode.scenes.map((scene) => scene.narration).join('\n\n');
      const compliance = runCompliance({
        scriptText: script, metadata: { title: episode.title, description: episode.description, tags: [] },
        flags: { hasAffiliateLinks: false, hasSponsor: false, aiGeneratedContent: true, thirdPartyFootage: false }
      });
      if (!compliance.passed) {
        await defer('editorial_review');
        continue;
      }
      const id = randomUUID();
      const dir = path.join(inputRoot, AUTONOMOUS_WORKSPACE_ID, id);
      const job: RenderJobRequest = {
        id, projectId: id, userId: AUTONOMOUS_WORKSPACE_ID, kind: 'render', title: episode.title, script, durationMinutes: 2,
        storyboardScenes: episode.scenes.length, shortsCount: Math.min(episode.shorts.length, options.autonomy.shortsPerVideo),
        shortDurationSeconds: 30, style: candidate.lane === 'family' ? 'punchy' : candidate.lane === 'news' ? 'documentary' : 'cinematic-clean',
        autonomousPlan: {
          voice, thumbnailText: episode.thumbnailText, shorts: episode.shorts,
          scenes: episode.scenes.map(({ heading, narration, motion }) => ({ heading, narration, motion })),
          notes: notesFor(candidate, episode, coverage.evidence)
        },
        enqueuedAt: at
      };
      renderQueueInput.parse(job);
      await client.multi().lPush(ATTEMPTS, String(dependencies.now?.().getTime() ?? Date.now())).lTrim(ATTEMPTS, 0, 7).exec();
      await fs.mkdir(dir, { recursive: true });
      const design = await writeEpisodeArtwork(dir, episode.scenes, dependencies);
      const record: EpisodeRecord = {
        jobId: id, topic: candidate.topic, title: episode.title, description: episode.description, lane: candidate.lane, audience: candidate.audience,
        score: candidate.score, createdAt: at, sources: coverage.evidence.sources, coverage: coverage.summary, design, editorial
      };
      const result: LatestCycle = { status: 'queued', at, topic: candidate.topic, projectId: id, opportunityScore: candidate.score };
      const accepted = await client.eval(enqueueScript, {
        keys: [LOCK, STATUS, QUEUE, RECORDS, LATEST, RESEARCH_QUEUE],
        arguments: [token, id, JSON.stringify({ jobId: id, status: 'queued', kind: 'render', updatedAt: at }),
          JSON.stringify(job), JSON.stringify(record), JSON.stringify(result),
          JSON.stringify(research.filter((topic) => researchKey(topic.candidate) !== key))]
      });
      if (accepted !== 1) {
        await fs.rm(dir, { recursive: true, force: true });
        return save('skipped', 'The production lease expired before queueing.');
      }
      return result;
    }
    return save('skipped', 'Research findings were saved. See the research queue for each topic’s status.');
  } catch (error) {
    return save('failed', error instanceof Error ? error.message.slice(0, 240) : 'The production cycle failed.');
  } finally {
    if (locked) await client.eval(releaseScript, { keys: [LOCK], arguments: [token] }).catch(() => undefined);
    if (client.isOpen) await client.quit().catch(() => undefined);
  }
}
