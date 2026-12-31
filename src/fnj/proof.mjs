// Private timing proofs are a separate profile. They never satisfy the pilot master gate.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
export const id = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(s);
export const text = s => typeof s === 'string' && s.trim().length > 0;
export const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const range = (r, n) => Number.isSafeInteger(r.start) && r.start >= 0 &&
  Number.isSafeInteger(r.end) && r.end > r.start && r.end <= n;

function run(bin, args) {
  const result = spawnSync(bin, ['-v', 'error', ...args], {
    timeout: 900000, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024
  });
  requireThat(result.status === 0 && !result.error && !result.stderr,
    'Media check failed: ' + (result.error?.message || result.stderr?.slice(-500)));
  return result.stdout;
}

function probe(file, frames) {
  const fields = 'stream=codec_type,codec_name,channels,width,height,r_frame_rate,avg_frame_rate,field_order,sample_rate,time_base,duration_ts,start_time';
  const args = ['-protocol_whitelist', 'file', '-show_streams'];
  if (frames) args.push('-show_frames');
  args.push('-show_entries', fields + (frames ? ':frame=media_type,best_effort_timestamp_time' : ''), '-of', 'json', file);
  return JSON.parse(run('/usr/bin/ffprobe', args));
}

function decode(file) {
  run('/usr/bin/ffmpeg', ['-nostdin', '-xerror', '-protocol_whitelist', 'file',
    '-i', file, '-map', '0', '-f', 'null', '-']);
}

export function checkRecording(file) {
  const { streams } = probe(file, false);
  requireThat(streams.length === 1 && streams[0].codec_type === 'audio' &&
    streams[0].sample_rate === '48000' && Number(streams[0].duration_ts) > 0,
    'A standalone 48 kHz recording is required');
  decode(file);
}

export function checkMedia(file, fps, count) {
  requireThat(fps === '60/1' || fps === '30/1', 'Private proofs require 60/1 or 30/1');
  const rate = parseInt(fps, 10);
  const { streams, frames } = probe(file, true);
  const video = streams.filter(s => s.codec_type === 'video');
  const audio = streams.filter(s => s.codec_type === 'audio');
  requireThat(video.length === 1 && audio.length <= 1 && streams.length === video.length + audio.length,
    'Use one video stream and at most one audio stream');
  const v = video[0];
  requireThat(v.width * 9 === v.height * 16 && v.field_order === 'progressive' &&
    v.r_frame_rate === fps && v.avg_frame_rate === fps, 'Expected 16:9 progressive video at declared FPS');
  const pictures = frames.filter(f => f.media_type === 'video');
  requireThat(pictures.length === count && pictures.every((f, i) =>
    Math.abs(Number(f.best_effort_timestamp_time) - i / rate) < 0.0006), 'Wrong frame count or CFR timing');
  // MP4 edit lists can trim the final AAC packet. Check the presented duration.
  if (audio.length) {
    const a = audio[0];
    const [num, den] = a.time_base.split('/').map(Number);
    requireThat(a.sample_rate === '48000' && Math.abs(Number(a.start_time)) < 0.0006 &&
      Math.abs(Number(a.duration_ts) * num / den - count / rate) <= 0.0011,
    'Expected 48 kHz mix aligned with the picture');
  }
  decode(file);
  return { width: v.width, height: v.height, fps, frameCount: count, hasAudio: !!audio.length, channels: audio[0]?.channels ?? 0 };
}

// Frame purpose is determined per frame from visible cues, never from the shot name.
// An offscreen line may overlap an action. Two simultaneous on-camera speakers
// require separate layers and are outside this single-mouth proof schema.
export function classify(p) {
  const frames = p.frames;
  requireThat(Array.isArray(frames) && frames.length > 0 && Array.isArray(p.cues), 'Frame and cue registers required');
  requireThat(p.kind === (p.cues.length ? 'dialogue' : 'action'), 'Wrong proof kind for cues');
  const ids = new Set(), visible = new Map(), poses = new Map(), sources = new Set();
  const counts = { action: 0, reaction: 0, dialogue: 0 };
  for (const c of p.cues) {
    requireThat(id(c.id) && !ids.has(c.id) && id(c.speaker) && text(c.text) && range(c, frames.length) &&
      ['visible', 'offscreen'].includes(c.visibility) && (c.take === null || id(c.take)), 'Invalid cue ' + c.id);
    ids.add(c.id);
    if (c.visibility === 'offscreen') continue;
    poses.set(c.id, new Set());
    for (let i = c.start; i < c.end; i++) {
      requireThat(!visible.has(i), 'Two visible cues at frame ' + i);
      visible.set(i, c);
    }
  }
  for (const [i, f] of frames.entries()) {
    requireThat(f.frame === i && id(f.asset) && text(f.pose), 'Missing frame, source or pose at ' + i);
    sources.add(f.asset);
    const c = visible.get(i);
    if (c) {
      requireThat(f.type === 'dialogue' && f.speaker === c.speaker && text(f.mouth),
        'Visible dialogue needs matching speaker and integrated mouth at ' + i);
      poses.get(c.id).add(f.mouth.trim().toLowerCase());
    } else {
      requireThat(['action', 'reaction'].includes(f.type) && f.speaker == null && f.mouth == null,
        'Speech metadata outside visible dialogue at ' + i);
    }
    counts[f.type]++;
  }
  for (const c of p.cues) if (poses.has(c.id)) {
    const shapes = poses.get(c.id);
    requireThat([...shapes].some(m => !['closed', 'rest', 'neutral', 'hold', 'none'].includes(m)) &&
      (c.end - c.start < parseInt(p.fps, 10) / 5 || shapes.size > 1), 'Static visible speech at ' + c.id);
  }
  return { counts, sources: [...sources] };
}

export function checkReview(p, r, coordinator) {
  requireThat(id(r.reviewer) && ![p.owner, coordinator].includes(r.reviewer), 'Independent reviewer required');
  requireThat(Array.isArray(r.ranges) && r.ranges.length, 'Frame-range review required');
  let next = 0;
  for (const segment of r.ranges) {
    requireThat(range(segment, p.frames.length) && segment.start === next, 'Gap or overlap in review coverage');
    const checks = ['likeness', 'motion', 'continuity', 'playback'];
    const cues = p.cues.filter(c => c.start < segment.end && c.end > segment.start);
    if (cues.length) checks.push('audibleVoice');
    if (cues.some(c => c.visibility === 'visible')) checks.push('integratedMouth', 'lipSync');
    for (const key of checks) {
      const item = segment.checks?.[key];
      requireThat(item?.status === 'pass' && text(item.evidence), 'Open review at ' + next + ' / ' + key);
    }
    next = segment.end;
  }
  requireThat(next === p.frames.length, 'Incomplete review coverage');
}

// Compare the exact presentation interval in decoded PCM, including both channels.
// A matching segment establishes provenance, never the identity of its speaker.
export function matchSegment(source, recording, { startMs, endMs }) {
  const { streams } = probe(recording, false);
  const voice = streams[0];
  const start = startMs * 48, end = endMs * 48;
  requireThat(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 &&
    end > start && streams.length === 1 && voice?.codec_name === 'pcm_s16le' &&
    voice.channels === 2 && voice.sample_rate === '48000' && voice.time_base === '1/48000' &&
    Number(voice.duration_ts) === end - start, 'Expected exact-length stereo PCM16 at 48 kHz');
  const input = probe(source, false);
  requireThat(input.streams.some(s => s.codec_type === 'video') &&
    input.streams.filter(s => s.codec_type === 'audio').length === 1, 'Expected one episode audio stream and picture');
  const expected = pcm(source, start, end);
  const actual = pcm(recording, 0, end - start, false);
  requireThat(actual.equals(expected), 'PCM does not match original episode interval');
  return { pcmHash: createHash('sha256').update(actual).digest('hex'), samplesPerChannel: end - start,
    sampleRate: 48000, channels: 2, format: 's16le' };
}

function pcm(file, start, end, trim = true) {
  const size = (end - start) * 4;
  const filter = trim ? ['-af', 'aresample=48000,atrim=start_sample=' + start + ':end_sample=' + end] : [];
  const result = spawnSync('/usr/bin/ffmpeg', [
    '-v', 'error', '-nostdin', '-xerror', '-protocol_whitelist', 'file', '-i', file, '-map', '0:a:0',
    ...filter, '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', '-f', 's16le', '-'
  ], { timeout: 900000, maxBuffer: size + 65536 });
  requireThat(result.status === 0 && !result.error && !result.stderr.length && result.stdout.length === size,
    'Source interval unavailable or wrong number of decoded samples');
  return result.stdout;
}

// Original lines may be split for changes in visibility. Silence can be trimmed,
// but counting a repeated portion twice must never extend the coverage.
export function checkWindow(p, takes) {
  const w = p.sourceWindow;
  const fps = parseInt(p.fps, 10);
  requireThat(id(w?.asset) && Number.isSafeInteger(w.startMs) && Number.isSafeInteger(w.endMs) &&
    w.startMs >= 0 && w.endMs > w.startMs && Number.isSafeInteger(w.endMs * 48) &&
    Math.abs((w.endMs - w.startMs) - p.frames.length * 1000 / fps) <= 0.5,
    'Source window must match picture duration to the nearest millisecond');
  const coverage = [];
  for (const take of takes) {
    const start = (take.startMs - w.startMs) * fps / 1000;
    const end = (take.endMs - w.startMs) * fps / 1000;
    requireThat(take.source === w.asset && start >= -1 && end <= p.frames.length + 1,
      'Wrong source or window does not include ' + take.id);
    const parts = p.cues.filter(c => c.take === take.id).sort((a,b) => a.start - b.start);
    let covered = 0, prev = -1;
    for (const c of parts) {
      requireThat(c.start >= start - 1 && c.end <= end + 1 && c.start >= prev &&
        c.end > start && c.start < end, 'Overlapping or misplaced cue ' + c.id);
      covered += Math.min(c.end, end) - Math.max(c.start, start);
      prev = c.end;
    }
    requireThat(covered >= (end - start) / 2, 'Insufficient cue coverage for ' + take.id);
    coverage.push({ take: take.id, portions: parts.length, fraction: covered / (end - start) });
  }
  return coverage;
}

// AAC cannot be compared byte-for-byte with PCM. Compare synchronized channels
// without lag searching or gain compensation. Test all audio, including pauses.
export function compareWindow(source, proof, w) {
  const start = w.startMs * 48, end = w.endMs * 48, samples = end - start;
  const expected = pcm(source, start, end);
  const actual = pcm(proof, 0, samples);
  const windows = Math.ceil(samples / 9600); // <= 200 ms, equal lengths avoid a tiny final window
  let minCorrelation = 1, maxEnergyDriftDb = 0, active = 0;
  for (let i = 0; i < windows; i++) {
    const first = Math.floor(i * samples / windows);
    const last = Math.floor((i + 1) * samples / windows);
    for (let channel = 0; channel < 2; channel++) {
      let aa = 0, bb = 0, ab = 0;
      for (let j = first * 4 + channel * 2; j < last * 4; j += 4) {
        const a = expected.readInt16LE(j), b = actual.readInt16LE(j);
        aa += a * a;
        bb += b * b;
        ab += a * b;
      }
      const label = ' at sample ' + first + ', channel ' + (channel + 1);
      // Very quiet windows lack enough energy for a meaningful correlation.
      const quiet = (last - first) * 32768 ** 2 * 10 ** (-55 / 10);
      if (aa <= quiet) {
        requireThat(aa + bb - 2 * ab <= quiet, 'Unexpected audio in source pause' + label);
        continue;
      }
      const similarity = ab / Math.sqrt(aa * bb);
      const drift = Math.abs(10 * Math.log10(bb / aa));
      requireThat(similarity >= 0.95 && drift <= 1.5, 'Episode audio mismatch' + label +
        ' (correlation ' + similarity.toFixed(4) + ', energy drift ' + drift.toFixed(2) + ' dB)');
      minCorrelation = Math.min(minCorrelation, similarity);
      maxEnergyDriftDb = Math.max(maxEnergyDriftDb, drift);
      active++;
    }
  }
  requireThat(active > 0, 'Cannot verify a silent episode window');
  return { asset:w.asset, startMs:w.startMs, endMs:w.endMs, samplesPerChannel:samples, windows,
    activeChannelWindows:active, minCorrelation, maxEnergyDriftDb };
}
