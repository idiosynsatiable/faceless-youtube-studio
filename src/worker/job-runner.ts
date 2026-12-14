// Job runner for the safe FFmpeg assembly pipeline.

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { AssemblyJob, JobOutcome, WorkerConfig } from './types';
import { validateInputPath, safeJoinUnderRoot } from './path-allowlist';
import { buildPipeline, UnsafeArgumentError, type StageArgs, type BuiltPipeline } from './ffmpeg-args';
import { realSpawn, type SpawnFn } from './spawn';
import { verifyAutonomousExports } from './export-quality';

export interface JobRunnerOptions {
  config: WorkerConfig;
  /** Private directory created by this render's hydration, never taken from the queue. */
  generatedDir?: string;
  spawn?: SpawnFn;
  fsImpl?: {
    mkdir: (p: string, opts: { recursive: boolean }) => Promise<void>;
    writeFile: (p: string, data: string) => Promise<void>;
    copyFile?: (source: string, destination: string) => Promise<void>;
  };
  defaultSubtitlesText?: string;
}

const DEFAULT_FS = {
  copyFile: fs.copyFile,
  mkdir: async (p: string, opts: { recursive: boolean }) => {
    await fs.mkdir(p, opts);
  },
  writeFile: async (p: string, data: string) => {
    await fs.writeFile(p, data, { encoding: 'utf8', flag: 'w' });
  }
};

function workDirFor(config: WorkerConfig, job: AssemblyJob): string {
  return path.join(config.outputsRoot, '_work', job.scope.userId, job.scope.projectId, job.id);
}

function outputDirFor(config: WorkerConfig, job: AssemblyJob): string {
  return path.join(config.outputsRoot, job.scope.userId, job.scope.projectId, job.id);
}

export async function runAssemblyJob(job: AssemblyJob, options: JobRunnerOptions): Promise<JobOutcome> {
  const log: string[] = [];
  const outputs: JobOutcome['outputs'] = [];
  const spawnFn = options.spawn ?? realSpawn;
  const fsImpl = options.fsImpl ?? DEFAULT_FS;

  const validatedInputs: { path: string; role: string }[] = [];
  const scratch = options.generatedDir;
  const generatedRoot = scratch && path.dirname(scratch) === path.join(options.config.outputsRoot, '_work')
    && /^script-[A-Za-z0-9]{6}$/.test(path.basename(scratch)) ? [scratch] : [];
  for (const input of job.inputs) {
    const allowed = input.license === 'studio-generated' ? generatedRoot : options.config.inputsAllowlist;
    const validated = validateInputPath(input.path, allowed);
    const resolved = validated.resolved;
    // Check the real file too. Only test doubles may skip filesystem access.
    const real = !options.fsImpl && validated.ok && resolved ? await fs.realpath(resolved).catch(() => '') : resolved;
    if (!validated.ok || !resolved || !real || !validateInputPath(real, allowed).ok) {
      const reason = validated.reason ?? (real ? 'invalid file location' : 'unreadable file');
      return {
        jobId: job.id,
        status: 'rejected',
        outputs: [],
        log: [`input rejected: ${input.path} (${reason})`],
        errorMessage: `input rejected: ${path.basename(input.path)} (${reason})`,
        errorCategory: 'invalid_input_path'
      };
    }
    validatedInputs.push({ path: real, role: input.role });
  }

  if (!validatedInputs.some((input) => input.role === 'broll' || input.role === 'thumbnail_still')) {
    return {
      jobId: job.id,
      status: 'rejected',
      outputs: [],
      log: ['render requires at least one video or still image'],
      errorMessage: 'render requires at least one video or still image',
      errorCategory: 'invalid_input_path'
    };
  }
  log.push(`validated ${validatedInputs.length} asset(s)`);

  const narration = job.qualityNarration;
  const attempt = narration ? randomUUID() : '';
  const workRoot = workDirFor(options.config, job);
  const workDir = attempt ? `${workRoot}-${attempt}` : workRoot;
  const releaseDir = path.join(outputDirFor(options.config, job), attempt);
  const outputDir = attempt ? path.join(workDir, 'exports') : releaseDir;
  for (const dir of [workDir, outputDir, releaseDir]) {
    const safe = safeJoinUnderRoot(options.config.outputsRoot, path.relative(options.config.outputsRoot, dir));
    if (!safe.ok) {
      return {
        jobId: job.id,
        status: 'rejected',
        outputs: [],
        log: [`output path rejected: ${dir} (${safe.reason})`],
        errorMessage: `output path rejected: ${dir} (${safe.reason})`,
        errorCategory: 'output_path_not_writable'
      };
    }
  }
  await fsImpl.mkdir(workDir, { recursive: true });
  await fsImpl.mkdir(outputDir, { recursive: true });

  try {
    return await renderStages();
  } finally {
    if (!options.fsImpl) await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }

  async function renderStages(): Promise<JobOutcome> {
    const uploadedCaption = validatedInputs.find((input) => input.role === 'caption_track');
    let captionPath: string | undefined;
    if (uploadedCaption) {
      captionPath = uploadedCaption.path;
      log.push(`using uploaded caption track ${path.basename(captionPath)}`);
    } else if (options.defaultSubtitlesText || job.subtitlesText) {
      captionPath = path.join(workDir, `${job.scope.baseFilename}.srt`);
      await fsImpl.writeFile(
        captionPath,
        options.defaultSubtitlesText ?? job.subtitlesText ?? ''
      );
    }

    let pipeline: BuiltPipeline;
    try {
      pipeline = buildPipeline(
        { inputs: validatedInputs, workDir, outputDir, baseFilename: job.scope.baseFilename },
        job.plan,
        captionPath
      );
    } catch (err) {
      if (err instanceof UnsafeArgumentError) {
        return {
          jobId: job.id,
          status: 'rejected',
          outputs: [],
          log: [`unsafe argument: ${err.message}`],
          errorMessage: err.message,
          errorCategory: 'unsafe_argument'
        };
      }
      throw err;
    }

    await fsImpl.writeFile(pipeline.concatListPath, pipeline.concatListContent);

    const stages: StageArgs[] = [
      ...pipeline.normalizeStages,
      pipeline.concatStage,
      ...(pipeline.audioStage ? [pipeline.audioStage] : []),
      ...(pipeline.overlayStage ? [pipeline.overlayStage] : []),
      ...pipeline.exportStages
    ];

    for (const stage of stages) {
      log.push(`running ${stage.stage}${stage.exportProfile ? ` (${stage.exportProfile})` : ''}`);
      let result;
      try {
        result = await spawnFn(options.config.ffmpegBinary, stage.args, { timeoutMs: options.config.jobTimeoutMs });
      } catch (err) {
        return {
          jobId: job.id,
          status: 'failed',
          outputs: narration ? [] : outputs,
          log: [...log, `spawn error: ${(err as Error).message}`],
          errorMessage: (err as Error).message,
          errorCategory: 'ffmpeg_failed'
        };
      }
      if (result.code !== 0) {
        return {
          jobId: job.id,
          status: 'failed',
          outputs: narration ? [] : outputs,
          log: [...log, `${stage.stage} exited with code ${result.code}`, result.stderr.slice(0, 4096)],
          errorMessage: `${stage.stage} exited with code ${result.code}`,
          errorCategory: 'ffmpeg_failed'
        };
      }
      if (stage.stage === 'export_master' || stage.stage === 'export_short' || stage.stage === 'thumbnail') {
        const profile = stage.profile;
        if (profile) {
          outputs.push({
            profile: profile.name,
            absolutePath: stage.outputPath,
            width: profile.width,
            height: profile.height,
            durationSeconds: stage.durationSeconds ?? 0
          });
        }
      }
    }

    if (captionPath && fsImpl.copyFile) {
      const extension = path.extname(captionPath) === '.vtt' ? '.vtt' : '.srt';
      const absolutePath = path.join(outputDir, `${job.scope.baseFilename}.captions${extension}`);
      await fsImpl.copyFile(captionPath, absolutePath);
      outputs.push({ profile: 'Caption track', absolutePath, width: 0, height: 0, durationSeconds: 0 });
    }

    if (job.productionNotes) {
      const absolutePath = path.join(outputDir, `${job.scope.baseFilename}.production-notes.txt`);
      await fsImpl.writeFile(absolutePath, job.productionNotes);
      outputs.push({ profile: 'Production notes', absolutePath, width: 0, height: 0, durationSeconds: 0 });
    }
    if (!narration) {
      log.push(`completed ${outputs.length} export(s)`);
      return { jobId: job.id, status: 'completed', outputs, log };
    }

    const quality = await verifyAutonomousExports(outputs, job.plan.shortClips.length, narration, options.config, spawnFn);
    if (!quality.passed) {
      const summary = quality.checks.flatMap(({ profile, issues }) => issues.map((issue) => `${profile}: ${issue}`)).join(' ');
      return { jobId: job.id, status: 'rejected', outputs: [], log, quality,
        errorMessage: summary, errorCategory: 'quality_failed' };
    }
    const receiptPath = path.join(outputDir, `${job.scope.baseFilename}.quality-report.json`);
    await fsImpl.writeFile(receiptPath, JSON.stringify(quality, null, 2) + '\n');
    outputs.push({ profile: 'Quality report', absolutePath: receiptPath, width: 0, height: 0, durationSeconds: 0 });
    await fs.mkdir(path.dirname(releaseDir), { recursive: true });
    await fs.rename(outputDir, releaseDir);
    log.push(`verified and released ${outputs.length} export(s)`);
    return { jobId: job.id, status: 'completed', outputs: outputs.map((output) => ({
      ...output, absolutePath: path.join(releaseDir, path.basename(output.absolutePath))
    })), log, quality };
  }
}
