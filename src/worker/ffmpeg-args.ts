// FFmpeg argument builder. Produces argv arrays only; commands are executed with shell:false.

import path from 'node:path';
import type { AssemblyPlan, ExportProfile } from '@/lib/video-assembler';

export type SafeArg = string;

export class UnsafeArgumentError extends Error {
  constructor(message: string, public readonly value: string) {
    super(message);
    this.name = 'UnsafeArgumentError';
  }
}

const SHELL_METACHARS = /[;|&`$<>\\\n\r"']/;
const FLAG_INJECTION_PREFIX = /^-/;
const FFMPEG_FLAG_ALLOWLIST = new Set<string>([
  '-y', '-i', '-f', '-c:v', '-c:a', '-c:s', '-r', '-b:v', '-b:a', '-vf', '-af',
  '-filter_complex', '-map', '-ss', '-t', '-to', '-aspect', '-pix_fmt', '-preset', '-crf',
  '-movflags', '-frames:v', '-frames:a', '-vsync', '-async', '-shortest', '-loop', '-codec:v',
  '-codec:a', '-strict', '-safe', '-protocol_whitelist', '-loglevel', '-progress', '-nostats',
  '-an', '-vn', '-threads', '-filter_threads', '-format_whitelist'
]);

export function safeArg(value: string, kind: 'flag' | 'value' = 'value'): SafeArg {
  if (typeof value !== 'string') throw new UnsafeArgumentError('non-string argument', String(value));
  if (value.length === 0) throw new UnsafeArgumentError('empty argument', value);
  if (SHELL_METACHARS.test(value)) {
    throw new UnsafeArgumentError(`shell metacharacter in argument: ${JSON.stringify(value)}`, value);
  }
  if (kind === 'flag') {
    if (!FFMPEG_FLAG_ALLOWLIST.has(value)) throw new UnsafeArgumentError(`flag not in allowlist: ${value}`, value);
  } else if (FLAG_INJECTION_PREFIX.test(value)) {
    throw new UnsafeArgumentError(`value starts with hyphen and could be parsed as flag: ${value}`, value);
  }
  return value;
}

export function safeArgs(values: { value: string; kind?: 'flag' | 'value' }[]): SafeArg[] {
  return values.map((v) => safeArg(v.value, v.kind ?? 'value'));
}

export interface BuildContext {
  inputs: { path: string; role: string }[];
  workDir: string;
  outputDir: string;
  baseFilename: string;
}

export interface StageArgs {
  stage: 'normalize' | 'concat' | 'audio_mux' | 'overlay' | 'export_master' | 'export_short' | 'thumbnail';
  inputIndex?: number;
  exportProfile?: string;
  profile?: ExportProfile;
  args: SafeArg[];
  outputPath: string;
  durationSeconds?: number;
}

const NORMALIZED_EXT = '.normalized.mp4';

function visualInputs(ctx: BuildContext) {
  return ctx.inputs.filter((input) => input.role === 'broll' || input.role === 'thumbnail_still');
}

function scaleFilter(width: number, height: number): string {
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
}

// zoompan snaps the moving crop to whole chroma samples. The portrait crop
// then magnifies those steps. Reproject a centered rectangle at subpixel
// precision on the existing 1080p canvas, without an oversized intermediate.
function stillMotion(scene: AssemblyPlan['timeline'][number]): string {
  if (scene.motion !== 'push-in' && scene.motion !== 'pull-back') return '';
  const last = Math.max(1, Math.round(scene.durationSeconds * 30) - 1);
  const zoom = scene.motion === 'push-in' ? `(1+0.07*on/${last})` : `(1.07-0.07*on/${last})`;
  const left = `W/2-W/2/${zoom}`, right = `W/2+W/2/${zoom}`;
  const top = `H/2-H/2/${zoom}`, bottom = `H/2+H/2/${zoom}`;
  // Set the output cadence before evaluating the frame number. Looped
  // image inputs normally arrive at 25 fps.
  return `,fps=30,format=yuv420p,perspective=x0=${left}:y0=${top}:x1=${right}:y1=${top}` +
    `:x2=${left}:y2=${bottom}:x3=${right}:y3=${bottom}:sense=source:eval=frame:interpolation=linear`;
}

function localMediaArgs(): SafeArg[] {
  return ['-y', '-loglevel', 'error', '-filter_threads', '2'];
}

function localInput(filepath: string, formats: string): SafeArg[] {
  return safeArgs([
    { value: '-protocol_whitelist', kind: 'flag' }, { value: 'file' },
    { value: '-format_whitelist', kind: 'flag' }, { value: formats },
    { value: '-i', kind: 'flag' }, { value: filepath }
  ]);
}

export function buildNormalizeArgs(ctx: BuildContext, plan: AssemblyPlan): StageArgs[] {
  const visuals = visualInputs(ctx);
  if (visuals.length === 0) return [];

  return plan.timeline.map((scene, sceneIdx) => {
    const input = visuals[sceneIdx % visuals.length];
    const out = path.join(ctx.workDir, `scene_${sceneIdx}${NORMALIZED_EXT}`);
    const duration = String(Math.max(1 / 30, scene.durationSeconds));
    const baseScale = scaleFilter(1920, 1080);
    const still = input.role === 'thumbnail_still';
    const loopClip = !still && /^shot-\d{2}\.mp4$/.test(path.basename(input.path)) && scene.motion !== undefined;
    const picture = still ? baseScale + stillMotion(scene) : baseScale;
    const videoFilter = still || loopClip ? picture : `${baseScale},tpad=stop_mode=clone:stop_duration=${duration}`;
    const args: SafeArg[] = [
      ...localMediaArgs(),
      ...(still ? [safeArg('-loop', 'flag'), safeArg('1')] : loopClip ? ['-stream_loop', '-1'] : []),
      ...localInput(input.path, input.role === 'thumbnail_still' ? 'image2,png_pipe,jpeg_pipe,webp_pipe,mjpeg' : 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm'),
      safeArg('-t', 'flag'), safeArg(duration),
      safeArg('-vf', 'flag'), safeArg(videoFilter),
      safeArg('-c:v', 'flag'), safeArg('libx264'),
      safeArg('-an', 'flag'),
      safeArg('-pix_fmt', 'flag'), safeArg('yuv420p'),
      safeArg('-r', 'flag'), safeArg('30'),
      safeArg('-threads', 'flag'), safeArg('2'), safeArg('-preset', 'flag'), safeArg('veryfast'),
      safeArg('-crf', 'flag'), safeArg('20'),
      safeArg(out)
    ];
    return { stage: 'normalize', inputIndex: sceneIdx, args, outputPath: out };
  });
}

export function buildConcatListContent(normalizedPaths: string[]): string {
  return normalizedPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n';
}

export function buildConcatArgs(ctx: BuildContext, listFilePath: string): StageArgs {
  const out = path.join(ctx.workDir, `${ctx.baseFilename}.timeline.mp4`);
  const args: SafeArg[] = [
    ...localMediaArgs(),
    safeArg('-f', 'flag'), safeArg('concat'), safeArg('-safe', 'flag'), safeArg('0'),
    ...localInput(listFilePath, 'concat,mov,mp4,m4a,3gp,3g2,mj2'),
    safeArg('-c:v', 'flag'), safeArg('copy'), safeArg('-an', 'flag'),
    safeArg('-movflags', 'flag'), safeArg('+faststart'), safeArg(out)
  ];
  return { stage: 'concat', args, outputPath: out };
}

export function buildAudioMuxArgs(
  ctx: BuildContext,
  timelinePath: string,
  narrationPath?: string,
  musicPath?: string
): StageArgs | undefined {
  if (!narrationPath && !musicPath) return undefined;

  const out = path.join(ctx.workDir, `${ctx.baseFilename}.with_audio.mp4`);
  if (narrationPath && musicPath) {
    const args: SafeArg[] = [
      ...localMediaArgs(),
      ...localInput(timelinePath, 'mov,mp4,m4a,3gp,3g2,mj2'),
      ...localInput(narrationPath, 'wav,mp3,mov,mp4,m4a,3gp,3g2,mj2,aac,flac'),
      ...localInput(musicPath, 'wav,mp3,mov,mp4,m4a,3gp,3g2,mj2,aac,flac'),
      safeArg('-filter_complex', 'flag'), safeArg('[1:a][2:a]amix=inputs=2:duration=longest:weights=1 0.25,apad[aout]'),
      safeArg('-map', 'flag'), safeArg('0:v:0'),
      safeArg('-map', 'flag'), safeArg('[aout]'),
      safeArg('-c:v', 'flag'), safeArg('copy'),
      safeArg('-c:a', 'flag'), safeArg('aac'),
      safeArg('-b:a', 'flag'), safeArg('192k'),
      safeArg('-shortest', 'flag'), safeArg(out)
    ];
    return { stage: 'audio_mux', args, outputPath: out };
  }

  const audioPath = narrationPath ?? musicPath!;
  const args: SafeArg[] = [
    ...localMediaArgs(),
    ...localInput(timelinePath, 'mov,mp4,m4a,3gp,3g2,mj2'),
    ...localInput(audioPath, 'wav,mp3,mov,mp4,m4a,3gp,3g2,mj2,aac,flac'),
    safeArg('-map', 'flag'), safeArg('0:v:0'),
    safeArg('-map', 'flag'), safeArg('1:a:0'),
    safeArg('-af', 'flag'), safeArg('apad'),
    safeArg('-c:v', 'flag'), safeArg('copy'),
    safeArg('-c:a', 'flag'), safeArg('aac'),
    safeArg('-b:a', 'flag'), safeArg('192k'),
    safeArg('-shortest', 'flag'), safeArg(out)
  ];
  return { stage: 'audio_mux', args, outputPath: out };
}

export function buildOverlayArgs(ctx: BuildContext, mediaPath: string, srtPath: string): StageArgs {
  const out = path.join(ctx.workDir, `${ctx.baseFilename}.with_captions.mp4`);
  const args: SafeArg[] = [
    ...localMediaArgs(),
    ...localInput(mediaPath, 'mov,mp4,m4a,3gp,3g2,mj2'),
    safeArg('-vf', 'flag'), safeArg(`subtitles=${srtPath}`),
    safeArg('-c:v', 'flag'), safeArg('libx264'),
    safeArg('-c:a', 'flag'), safeArg('copy'),
    safeArg('-pix_fmt', 'flag'), safeArg('yuv420p'),
    safeArg('-threads', 'flag'), safeArg('2'), safeArg('-preset', 'flag'), safeArg('veryfast'), safeArg('-crf', 'flag'), safeArg('20'),
    safeArg(out)
  ];
  return { stage: 'overlay', args, outputPath: out };
}

export function buildExportArgs(ctx: BuildContext, sourcePath: string, profile: ExportProfile): StageArgs {
  const safeProfile = profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const isThumbnail = profile.fps === 0 && profile.bitrateKbps === 0;
  const out = path.join(ctx.outputDir, `${ctx.baseFilename}.${safeProfile}${isThumbnail ? '.jpg' : '.mp4'}`);
  if (isThumbnail) {
    return {
      stage: 'thumbnail', exportProfile: profile.name, profile, outputPath: out,
      args: [
        ...localMediaArgs(),
        ...localInput(sourcePath, sourcePath.endsWith('.png') ? 'image2,png_pipe' : 'mov,mp4,m4a,3gp,3g2,mj2'), safeArg('-frames:v', 'flag'), safeArg('1'),
        safeArg('-vf', 'flag'), safeArg(scaleFilter(profile.width, profile.height)),
        safeArg(out)
      ]
    };
  }
  const stage: StageArgs['stage'] = profile.aspect === '9:16' ? 'export_short' : 'export_master';
  return {
    stage, exportProfile: profile.name, profile, outputPath: out,
    args: [
      ...localMediaArgs(),
      ...localInput(sourcePath, 'mov,mp4,m4a,3gp,3g2,mj2'),
      safeArg('-vf', 'flag'), safeArg(scaleFilter(profile.width, profile.height)),
      safeArg('-c:v', 'flag'), safeArg('libx264'), safeArg('-c:a', 'flag'), safeArg('aac'),
      safeArg('-r', 'flag'), safeArg(String(profile.fps)),
      safeArg('-b:v', 'flag'), safeArg(`${profile.bitrateKbps}k`),
      safeArg('-b:a', 'flag'), safeArg(`${profile.audioKbps}k`),
      safeArg('-pix_fmt', 'flag'), safeArg('yuv420p'),
      safeArg('-threads', 'flag'), safeArg('2'), safeArg('-preset', 'flag'), safeArg('veryfast'), safeArg('-crf', 'flag'), safeArg('20'),
      safeArg('-movflags', 'flag'), safeArg('+faststart'), safeArg(out)
    ]
  };
}

export function buildShortExportArgs(
  ctx: BuildContext,
  sourcePath: string,
  profile: ExportProfile,
  clipIndex: number,
  startSeconds: number,
  durationSeconds: number,
  subtitlesPath?: string
): StageArgs {
  const numberedProfile: ExportProfile = { ...profile, name: `YouTube Short ${clipIndex + 1} 9:16` };
  const out = path.join(ctx.outputDir, `${ctx.baseFilename}.youtube-short-${clipIndex + 1}.mp4`);
  const crop = `scale=${profile.width}:${profile.height}:force_original_aspect_ratio=increase:force_divisible_by=2,crop=${profile.width}:${profile.height},setsar=1`;
  const filter = subtitlesPath
    ? `${crop},setpts=PTS+${startSeconds}/TB,subtitles=${subtitlesPath},setpts=PTS-STARTPTS`
    : crop;

  return {
    stage: 'export_short', exportProfile: numberedProfile.name, profile: numberedProfile, outputPath: out, durationSeconds,
    args: [
      ...localMediaArgs(),
      safeArg('-ss', 'flag'), safeArg(String(Math.max(0, startSeconds))),
      ...localInput(sourcePath, 'mov,mp4,m4a,3gp,3g2,mj2'),
      safeArg('-t', 'flag'), safeArg(String(Math.max(1 / 30, durationSeconds))),
      safeArg('-vf', 'flag'), safeArg(filter),
      safeArg('-c:v', 'flag'), safeArg('libx264'), safeArg('-c:a', 'flag'), safeArg('aac'),
      safeArg('-r', 'flag'), safeArg(String(profile.fps)),
      safeArg('-b:v', 'flag'), safeArg(`${profile.bitrateKbps}k`),
      safeArg('-b:a', 'flag'), safeArg(`${profile.audioKbps}k`),
      safeArg('-pix_fmt', 'flag'), safeArg('yuv420p'),
      safeArg('-threads', 'flag'), safeArg('2'), safeArg('-preset', 'flag'), safeArg('veryfast'), safeArg('-crf', 'flag'), safeArg('20'),
      safeArg('-movflags', 'flag'), safeArg('+faststart'), safeArg(out)
    ]
  };
}

export interface BuiltPipeline {
  workDir: string;
  outputDir: string;
  normalizeStages: StageArgs[];
  concatStage: StageArgs;
  concatListPath: string;
  concatListContent: string;
  audioStage?: StageArgs;
  overlayStage?: StageArgs;
  exportStages: StageArgs[];
  outputs: string[];
}

export function buildPipeline(ctx: BuildContext, plan: AssemblyPlan, srtPath?: string): BuiltPipeline {
  const normalizeStages = buildNormalizeArgs(ctx, plan);
  if (normalizeStages.length === 0) {
    throw new UnsafeArgumentError('at least one visual input is required', ctx.baseFilename);
  }
  const concatListPath = path.join(ctx.workDir, 'concat-list.txt');
  const concatListContent = buildConcatListContent(normalizeStages.map((s) => s.outputPath));
  const concatStage = buildConcatArgs(ctx, concatListPath);
  const narrationInput = ctx.inputs.find((input) => input.role === 'narration');
  const musicInput = ctx.inputs.find((input) => input.role === 'music');
  const audioStage = buildAudioMuxArgs(ctx, concatStage.outputPath, narrationInput?.path, musicInput?.path);
  const timeline = audioStage?.outputPath ?? concatStage.outputPath;
  const overlayStage = srtPath ? buildOverlayArgs(ctx, timeline, srtPath) : undefined;
  const totalDuration = plan.timeline.reduce((sum, scene) => sum + scene.durationSeconds, 0);

  const baseProfiles = plan.exportProfiles.filter((profile) => profile.aspect !== '9:16');
  const cover = ctx.inputs.find((asset) => asset.role === 'cover');
  const exportStages: StageArgs[] = baseProfiles.map((profile) => ({
    ...buildExportArgs(ctx, profile.fps === 0 && cover ? cover.path : overlayStage?.outputPath ?? timeline, profile),
    durationSeconds: profile.fps ? totalDuration : 0
  }));

  const shortProfile = plan.exportProfiles.find((profile) => profile.name === 'YouTube Shorts 9:16')
    ?? { name: 'YouTube Shorts 9:16', width: 1080, height: 1920, aspect: '9:16', bitrateKbps: 8000, fps: 30, audioKbps: 192 };
  const shortCount = plan.shortClips.length;
  for (let i = 0; i < shortCount; i += 1) {
    // Each short uses its own timeline segment. Short source videos may yield fewer usable clips.
    const clipDuration = Math.min(plan.shortClips[i].durationSeconds, totalDuration);
    const start = plan.shortClips[i].startSeconds ?? i * clipDuration;
    if (start >= totalDuration || (i > 0 && totalDuration - start < 5)) break;
    exportStages.push(buildShortExportArgs(ctx, timeline, shortProfile, i, start, Math.min(clipDuration, totalDuration - start), srtPath));
  }

  return {
    workDir: ctx.workDir,
    outputDir: ctx.outputDir,
    normalizeStages,
    concatStage,
    concatListPath,
    concatListContent,
    audioStage,
    overlayStage,
    exportStages,
    outputs: exportStages.map((stage) => stage.outputPath)
  };
}
