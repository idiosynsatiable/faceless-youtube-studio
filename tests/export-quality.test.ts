import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { captionIssues, verifyAutonomousExports } from '@/worker/export-quality';
import type { SpawnFn } from '@/worker/spawn';

let folder: string | undefined;
afterEach(async () => {
  if (folder) await fs.rm(folder, { recursive: true, force: true });
  folder = undefined;
});

describe('autonomous export quality', () => {
  it('requires the approved narration and continuous cue timing', () => {
    const srt = '1\n00:00:00,000 --> 00:00:01,160\nThe original\n\n2\n00:00:01,160 --> 00:00:02,000\nnarration.';
    expect(captionIssues(srt, 'The original narration.', 2.08)).toEqual([]);
    expect(captionIssues(srt, 'The different narration.', 2.08)).toContain('Captions differ from the approved narration text.');
    expect(captionIssues(srt.replace('00:00:01,160 -->', '00:00:01,150 -->'), 'The original narration.', 2)).toEqual([
      'Caption timing is discontinuous at cue 2.'
    ]);
    expect(captionIssues(srt, 'The original narration.', 6)).toContain('Captions do not cover the master duration.');
  });

  it('rejects sustained silence and identifies missing exports', async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'export-quality-'));
    const master = path.join(folder, 'video.mp4');
    await fs.writeFile(master, 'probe fixture');
    const spawn: SpawnFn = async (_, args) => {
      if (args.includes('-show_entries')) {
        return { code: 0, stderr: '', stdout: JSON.stringify({ streams: [
          { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '30/1', duration: '10' },
          { codec_type: 'audio', codec_name: 'aac', duration: '10' }
        ] }) };
      }
      return { code: 0, stdout: '', stderr: '[silencedetect] silence_start: 0' };
    };
    const quality = await verifyAutonomousExports([
      { profile: 'YouTube long-form 16:9', absolutePath: master, width: 1920, height: 1080, durationSeconds: 10 }
    ], 1, 'Script text.', {
      inputsAllowlist: [folder], outputsRoot: folder, concurrency: 1, ffmpegBinary: '/usr/bin/ffmpeg', jobTimeoutMs: 5000
    }, spawn);
    expect(quality.passed).toBe(false);
    expect(quality.checks[0].issues).toEqual(['Detected sustained silence.']);
    expect(quality.checks[0].sha256).toBeUndefined();
    expect(quality.checks[1]).toEqual({ profile: 'YouTube Short 1 9:16', issues: ['Required export is missing.'] });
  });
});
