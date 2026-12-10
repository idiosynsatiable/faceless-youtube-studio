// Hydrates a render-only request directly from the shared asset volume.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { RenderJobRequest } from '@/lib/queue-producer';
import { planVideoAssembly } from '@/lib/video-assembler';
import { safeFilename } from '@/lib/security';
import { createScriptAssets } from './script-assets';
import type { AssemblyJob, AssetInput, WorkerConfig } from './types';

export interface RenderHydratorDeps {
  config: WorkerConfig;
  fsImpl?: {
    readdir(dir: string): Promise<string[]>;
    stat(path: string): Promise<{ size: number; isFile(): boolean }>;
  };
}

export type RenderHydrationResult =
  | { ok: true; job: AssemblyJob; generatedDir?: string }
  | { ok: false; reason: 'no_inputs' | 'no_visual_inputs' | 'inputs_dir_unreadable' | 'script_generation_failed'; detail: string };

const DEFAULT_FS = {
  readdir: (dir: string) => fs.readdir(dir),
  stat: async (p: string) => {
    const s = await fs.stat(p);
    return { size: s.size, isFile: () => s.isFile() };
  }
};

function inferRole(filename: string): AssetInput['role'] | undefined {
  const lower = filename.toLowerCase();
  if (/\.(mp4|mov|webm|mkv)$/.test(lower)) return 'broll';
  if (/\.(jpg|jpeg|png|webp)$/.test(lower)) return 'thumbnail_still';
  if (/\.(srt|vtt)$/.test(lower)) return 'caption_track';
  if (/\.(mp3|wav|m4a|aac|flac)$/.test(lower)) {
    return /(music|score|bed)/.test(lower) ? 'music' : 'narration';
  }
}

function clock(seconds: number): string {
  const total = Math.floor(seconds + .0001);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const time = `${String(minutes).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  return hours ? `${hours}:${time}` : time;
}

export async function hydrateRenderRequest(
  request: RenderJobRequest,
  deps: RenderHydratorDeps
): Promise<RenderHydrationResult> {
  const root = deps.config.inputsAllowlist[0] ?? '/var/lib/faceless-studio/inputs';
  const projectDir = path.join(root, request.userId, request.projectId);
  const fsImpl = deps.fsImpl ?? DEFAULT_FS;

  let entries: string[] = [];
  try {
    entries = await fsImpl.readdir(projectDir);
  } catch (err) {
    if (!request.script || (err as NodeJS.ErrnoException).code !== 'ENOENT') {
      return {
        ok: false,
        reason: 'inputs_dir_unreadable',
        detail: 'The project assets could not be read. Upload the files again or enter a script.'
      };
    }
  }

  const inputs: AssetInput[] = [];
  for (const name of entries.sort()) {
    const role = inferRole(name);
    if (name.startsWith('.') || !role) continue;
    const absolutePath = path.join(projectDir, name);
    try {
      const stat = await fsImpl.stat(absolutePath);
      if (!stat.isFile() || stat.size <= 0) continue;
      inputs.push({ path: absolutePath, role, license: 'operator-attested' });
    } catch {
      // Ignore files that disappear between directory scan and stat.
    }
  }

  const hasVisual = inputs.some((input) => input.role === 'broll' || input.role === 'thumbnail_still');
  if (!request.script && !hasVisual) {
    return {
      ok: false,
      reason: 'no_visual_inputs',
      detail: 'Upload at least one video or still image before rendering.'
    };
  }

  const plan = planVideoAssembly({
    title: request.title,
    durationMinutes: request.durationMinutes,
    shortsCount: request.shortsCount,
    storyboardScenes: request.storyboardScenes,
    style: request.style
  });

  let generatedDir: string | undefined;
  if (request.script) {
    generatedDir = path.join(projectDir, `.script-${request.id}`);
    try {
      const directed = request.autonomousPlan;
      const selectedVisuals = directed?.scenes.map((_, index) => {
        const shot = `shot-${String(index + 1).padStart(2, '0')}`;
        return inputs.find((asset) => path.basename(asset.path, '.mp4') === shot && asset.role === 'broll') ??
          inputs.find((asset) => path.basename(asset.path, '.png') === shot && asset.role === 'thumbnail_still');
      });
      const { assets, sceneDurations } = await createScriptAssets(
        { ...request, script: request.script }, generatedDir, !hasVisual, deps.config, selectedVisuals
      );
      if (directed) inputs.splice(0, inputs.length, ...assets);
      else inputs.unshift(...assets);
      plan.timeline = sceneDurations.map((durationSeconds, index) => ({
        sceneIndex: index + 1,
        durationSeconds: Math.ceil(durationSeconds * 30) / 30,
        transition: 'cut',
        motion: directed?.scenes[index]?.motion
      }));
    } catch (error) {
      await fs.rm(generatedDir, { recursive: true, force: true }).catch(() => undefined);
      return { ok: false, reason: 'script_generation_failed', detail: error instanceof Error ? error.message : 'Unable to generate script media.' };
    }
  }
  if (request.shortDurationSeconds) {
    const durationSeconds = request.shortDurationSeconds;
    plan.shortClips = plan.shortClips.map((clip) => ({ ...clip, durationSeconds }));
  }

  let productionNotes = request.autonomousPlan?.notes;
  if (request.autonomousPlan) {
    const maxSeconds = request.shortDurationSeconds ?? 30;
    const sceneStarts = [0];
    for (const scene of plan.timeline) sceneStarts.push(sceneStarts.at(-1)! + scene.durationSeconds);
    const used: { start: number; end: number }[] = [];
    const clips: typeof plan.shortClips = [];
    const starts = [...new Set(request.autonomousPlan.shorts)];
    for (const number of starts) {
      if (clips.length >= request.shortsCount) break;
      const start = sceneStarts[number - 1];
      if (start === undefined) continue;
      // End at a full scene when it fits. Otherwise bound the clip at the requested maximum.
      const nextStart = starts.filter((index) => index > number).map((index) => sceneStarts[index - 1]).sort((a, b) => a - b)[0];
      const limit = Math.min(start + maxSeconds, nextStart ?? sceneStarts.at(-1)!);
      const end = sceneStarts.filter((point) => point >= start + Math.min(10, maxSeconds * .7) && point <= limit + .0001).at(-1) ?? limit;
      if (end - start < 8 || used.some((clip) => start < clip.end - .005 && end > clip.start + .005)) continue;
      used.push({ start, end });
      clips.push({ source: `scene_${number}`, startSeconds: start, durationSeconds: end - start, profile: 'YouTube Shorts 9:16' });
    }
    plan.shortClips = clips;
    const anchors = [{ start: 0, title: request.autonomousPlan.scenes[0].heading }];
    const end = Math.floor(sceneStarts.at(-1)! + .0001);
    for (const [index, scene] of request.autonomousPlan.scenes.entries()) {
      const start = Math.floor(sceneStarts[index] + .0001);
      if (start - anchors.at(-1)!.start >= 10 && end - start >= 10) anchors.push({ start, title: scene.heading });
    }
    if (anchors.length >= 3) {
      productionNotes += '\n\nYouTube chapters\n' + anchors.map(({ start, title }) => `${clock(start)} ${title}`).join('\n');
    }
    if (clips.length) {
      productionNotes += '\n\nShort source ranges\n' + clips.map((clip, index) =>
        `Short ${index + 1} · ${clock(clip.startSeconds!)} – ${clock(clip.startSeconds! + clip.durationSeconds)} · ${clip.source.replace('_', ' ')}`
      ).join('\n');
    }
  }
  return {
    ok: true,
    generatedDir,
    job: {
      id: request.id,
      scope: {
        userId: request.userId,
        projectId: request.projectId,
        baseFilename: safeFilename(request.title, 'video-package')
      },
      plan,
      inputs,
      productionNotes,
      qualityNarration: request.autonomousPlan && request.script ? request.script : undefined,
      enqueuedAt: request.enqueuedAt
    }
  };
}
