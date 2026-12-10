import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SpawnFn } from './spawn';
import type { ExportQualityCheck, JobOutcome, ProductionQuality, WorkerConfig } from './types';

type Output = JobOutcome['outputs'][number];
type Stream = { codec_name?: string; codec_type?: string; width?: number; height?: number; r_frame_rate?: string; duration?: string };

const MASTER = 'YouTube long-form 16:9';
const CAPTIONS = 'Caption track';
const THUMBNAIL = 'Thumbnail still';
const TIMING = /^(\d{2}):([0-5]\d):([0-5]\d),(\d{3}) --> (\d{2}):([0-5]\d):([0-5]\d),(\d{3})$/;

function subtitleTime(parts: string[]): number {
  const [hours, minutes, seconds, milliseconds] = parts.map(Number);
  return hours * 3600 + minutes * 60 + seconds + milliseconds / 1000;
}

export function captionIssues(text: string, narration: string, duration: number): string[] {
  const cues = text.replace(/^\uFEFF/, '').trim().split(/\r?\n\s*\r?\n/);
  const words = [];
  let previousEnd = 0;
  for (const [index, cue] of cues.entries()) {
    const [id, range, ...lines] = cue.split(/\r?\n/);
    const timing = TIMING.exec(range ?? '');
    if (!timing || id !== String(index + 1) || !lines.join(' ').trim()) return ['Invalid SRT cue ' + (index + 1) + '.'];
    const start = subtitleTime(timing.slice(1, 5));
    const end = subtitleTime(timing.slice(5));
    if (start < previousEnd || start - previousEnd > .25 || end <= start) {
      return ['Caption timing is discontinuous at cue ' + (index + 1) + '.'];
    }
    previousEnd = end;
    words.push(...lines);
  }
  const issues = [];
  if (!Number.isFinite(duration) || Math.abs(duration - previousEnd) > .75) issues.push('Captions do not cover the master duration.');
  if (words.join(' ').trim().replace(/\s+/g, ' ') !== narration.trim().replace(/\s+/g, ' ')) {
    issues.push('Captions differ from the approved narration text.');
  }
  return issues;
}

async function inspectMedia(output: Output, config: WorkerConfig, spawn: SpawnFn, check: ExportQualityCheck) {
  const thumbnail = output.profile === THUMBNAIL;
  const input = ['-protocol_whitelist', 'file', '-format_whitelist', thumbnail ? 'jpeg_pipe,image2' : 'mov', '-i', output.absolutePath];
  const probe = await spawn(config.ffprobeBinary ?? path.join(path.dirname(config.ffmpegBinary), 'ffprobe'), [
    '-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height,r_frame_rate,duration', '-of', 'json', ...input
  ], { timeoutMs: 10_000 });
  if (probe.code !== 0) {
    check.issues.push('File could not be inspected as ' + (thumbnail ? 'JPEG.' : 'MP4.'));
    return;
  }
  const { streams = [] } = JSON.parse(probe.stdout) as { streams?: Stream[] };
  const video = streams.find((track) => track.codec_type === 'video');
  const audio = streams.find((track) => track.codec_type === 'audio');
  if (video?.codec_name !== (thumbnail ? 'mjpeg' : 'h264') || video.width !== output.width || video.height !== output.height) {
    check.issues.push('Unexpected video codec or dimensions.');
  }
  if (!thumbnail) {
    const duration = Number(video?.duration);
    const audioDuration = Number(audio?.duration);
    if (Number.isFinite(duration)) check.durationSeconds = duration;
    if (video?.r_frame_rate !== '30/1' || audio?.codec_name !== 'aac') check.issues.push('Expected 30 fps with AAC audio.');
    if (!Number.isFinite(duration) || !Number.isFinite(audioDuration) || duration <= 0 || audioDuration <= 0 ||
        Math.abs(duration - output.durationSeconds) > .5 || Math.abs(duration - audioDuration) > .5) {
      check.issues.push('Stream durations differ from the render plan or each other.');
    }
  }
  if (check.issues.length) return;
  const analysis = thumbnail ? ['-map', '0:v:0', '-frames:v', '1'] : [
    '-map', '0:v:0', '-map', '0:a:0', '-vf', 'blackdetect=d=2:pix_th=0.012:pic_th=0.995',
    '-af', 'silencedetect=n=-50dB:d=5'
  ];
  const decode = await spawn(config.ffmpegBinary, [
    '-nostdin', '-xerror', '-v', 'info', '-nostats', '-threads', '2', '-filter_threads', '2',
    ...input, ...analysis, '-f', 'null', '-'
  ], { timeoutMs: Math.min(config.jobTimeoutMs, 120_000) });
  if (decode.code !== 0) check.issues.push('Full file decoding failed.');
  if (/black_start:/.test(decode.stderr)) check.issues.push('Detected sustained black video.');
  if (/silence_start:/.test(decode.stderr)) check.issues.push('Detected sustained silence.');
}

export async function verifyAutonomousExports(
  outputs: Output[], shortsCount: number, narration: string, config: WorkerConfig, spawn: SpawnFn
): Promise<ProductionQuality> {
  const shorts = Array.from({ length: Math.max(1, shortsCount) }, (_, i) => 'YouTube Short ' + (i + 1) + ' 9:16');
  const profiles = [MASTER, ...shorts, 'Square 1:1 preview', THUMBNAIL, 'Production notes', CAPTIONS];
  const checks: ExportQualityCheck[] = [];
  let masterDuration = NaN;
  for (const profile of profiles) {
    const check: ExportQualityCheck = { profile, issues: [] };
    checks.push(check);
    const output = outputs.find((item) => item.profile === profile);
    if (!output) {
      check.issues.push('Required export is missing.');
      continue;
    }
    try {
      const stat = await fs.stat(output.absolutePath);
      check.bytes = stat.size;
      if (!stat.isFile() || !stat.size) {
        check.issues.push('Export is empty.');
        continue;
      }
      if (output.width) {
        await inspectMedia(output, config, spawn, check);
        if (profile === MASTER && check.durationSeconds !== undefined) masterDuration = check.durationSeconds;
      } else if (profile === CAPTIONS) {
        check.issues.push(...captionIssues(await fs.readFile(output.absolutePath, 'utf8'), narration, masterDuration));
      }
      if (!check.issues.length) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(output.absolutePath)) hash.update(chunk);
        check.sha256 = hash.digest('hex');
      }
    } catch {
      check.issues.push('Could not read or validate this file.');
    }
  }
  return { passed: checks.every((check) => !check.issues.length), checkedAt: new Date().toISOString(), checks };
}
