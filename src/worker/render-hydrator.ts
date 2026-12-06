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
      const { assets, sceneDurations } = await createScriptAssets(
        { ...request, script: request.script }, generatedDir, !hasVisual, deps.config
      );
      inputs.unshift(...assets);
      plan.timeline = sceneDurations.map((durationSeconds, index) => ({
        sceneIndex: index + 1,
        durationSeconds: Math.ceil(durationSeconds * 30) / 30,
        transition: 'cut'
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
      enqueuedAt: request.enqueuedAt
    }
  };
}
