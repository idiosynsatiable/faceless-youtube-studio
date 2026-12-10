import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUTONOMOUS_WORKSPACE_ID } from '@/lib/render-input';
import { profileForUpload, type PrivateUploadJob, type UploadAsset } from '@/lib/autopilot-upload-input';
import { validateInputPath } from '@/worker/path-allowlist';
import type { JobOutcome } from '@/worker/types';
import { QUEUE, RECORDS, RESULTS, STATUS, type EpisodeRecord, type productionRedis } from './production-state';

type Redis = ReturnType<typeof productionRedis>;
export const PRIVATE_UPLOADS = 'faceless:production:private-uploads';
export type Delivery = {
  jobId: string;
  state: 'queued' | 'sending' | 'retryable' | 'needs_review' | 'uploaded';
  updatedAt: string;
  detail?: string;
  videoId?: string;
};

const ENQUEUE = `
local old = redis.call('HGET', KEYS[1], ARGV[1])
if old and cjson.decode(old).state ~= 'retryable' then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('HSET', KEYS[2], ARGV[3], ARGV[4])
redis.call('RPUSH', KEYS[3], ARGV[5])
return 1
`;
const TRANSITION = `
local prev = redis.call('HGET', KEYS[1], ARGV[1])
if not prev then return 0 end
local record = cjson.decode(prev)
if record.jobId ~= ARGV[2] then return 0 end
if record.state == ARGV[3] or (ARGV[4] ~= '' and record.state == ARGV[4]) then
  redis.call('HSET', KEYS[1], ARGV[1], ARGV[5])
  return 1
end
return 0
`;

export function deliveryKey(renderId: string, asset: UploadAsset): string {
  return renderId + '/' + asset;
}

export async function readDelivery(client: Redis, renderId: string, asset: UploadAsset): Promise<Delivery | null> {
  const raw = await client.hGet(PRIVATE_UPLOADS, deliveryKey(renderId, asset));
  return raw ? JSON.parse(raw) as Delivery : null;
}

export async function submitPrivateUpload(client: Redis, job: PrivateUploadJob): Promise<boolean> {
  const record: Delivery = { jobId: job.id, state: 'queued', updatedAt: job.enqueuedAt };
  const sharedStatus = { jobId: job.id, status: 'queued', kind: job.kind, updatedAt: job.enqueuedAt };
  return (await client.eval(ENQUEUE, {
    keys: [PRIVATE_UPLOADS, STATUS, QUEUE],
    arguments: [deliveryKey(job.renderId, job.asset), JSON.stringify(record), job.id, JSON.stringify(sharedStatus), JSON.stringify(job)]
  })) === 1;
}

export async function changeDelivery(
  client: Redis,
  job: PrivateUploadJob,
  previous: Delivery['state'],
  state: Delivery['state'],
  result: Pick<Delivery, 'detail' | 'videoId'> = {}
): Promise<boolean> {
  const record: Delivery = { jobId: job.id, state, updatedAt: new Date().toISOString(), ...result };
  return (await client.eval(TRANSITION, {
    keys: [PRIVATE_UPLOADS],
    arguments: [deliveryKey(job.renderId, job.asset), job.id, previous,
      state === 'uploaded' ? 'needs_review' : '', JSON.stringify(record)]
  })) === 1;
}

const MAX_DESCRIPTION_BYTES = 5000;
const printable = (value: string) => value.replace(/[<>]/g, '').trim();

export async function readReleasedVideo(client: Redis, renderId: string, asset: UploadAsset, outputsRoot: string) {
  const [rows, saved] = await Promise.all([client.lRange(RECORDS, 0, 59), client.hGet(RESULTS, renderId)]);
  const episode = rows.map((row) => JSON.parse(row) as EpisodeRecord).find((item) => item.jobId === renderId);
  const outcome = saved && JSON.parse(saved) as JobOutcome;
  if (!episode || !episode.editorial || !outcome || outcome.status !== 'completed' || !outcome.quality?.passed) return null;
  const profile = profileForUpload(asset);
  const video = outcome.outputs.find((entry) => entry.profile === profile);
  const receipt = outcome.quality.checks.find((entry) => entry.profile === profile);
  const notes = outcome.outputs.find((entry) => entry.profile === 'Production notes');
  const notesReceipt = outcome.quality.checks.find((entry) => entry.profile === 'Production notes');
  if (!video || !notes || !receipt?.sha256 || !notesReceipt?.sha256) return null;
  try {
    const releaseRoot = path.join(await fs.realpath(outputsRoot), AUTONOMOUS_WORKSPACE_ID, renderId, renderId);
    const [filePath, notesPath] = await Promise.all([fs.realpath(video.absolutePath), fs.realpath(notes.absolutePath)]);
    if (!filePath.endsWith('.mp4') || !notesPath.endsWith('.txt') ||
        !validateInputPath(filePath, [releaseRoot]).ok || !validateInputPath(notesPath, [releaseRoot]).ok ||
        path.dirname(filePath) !== path.dirname(notesPath)) return null;
    const stat = await fs.stat(notesPath);
    if (!stat.isFile() || stat.size > 36_000) return null;
    const notesText = await fs.readFile(notesPath, 'utf8');
    if (hash(notesText) !== notesReceipt.sha256) return null;
    // Production notes always open with the approved title and description.
    const summary = episode.description ?? notesText.split('\n\n', 3)[1];
    if (!summary || !episode.sources.length) return null;
    const suffix = asset === 'master' ? '' : ' | Short ' + asset.slice(-1);
    const title = Array.from(printable(episode.title)).slice(0, 100 - suffix.length).join('') + suffix;
    const sources = episode.sources.map(({ title, url }) => printable(title) + '\n' + url).join('\n\n');
    const description = printable(summary) + '\n\nSources\n' + sources;
    if (!title.trim() || Buffer.byteLength(description) > MAX_DESCRIPTION_BYTES) return null;
    return { title, description, filePath, sha256: receipt.sha256, audience: episode.audience };
  } catch {
    return null;
  }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function approvalFor(video: { title: string; description: string; sha256: string }, channelId: string): string {
  return hash(JSON.stringify([video.title, video.description, video.sha256, channelId]));
}
