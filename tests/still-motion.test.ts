import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import type { AssemblyPlan } from '@/lib/video-assembler';
import { buildNormalizeArgs, buildShortExportArgs } from '@/worker/ffmpeg-args';

const ctx = {
  inputs: [{ role: 'thumbnail_still', path: '/work/still.png' }],
  workDir: '/work', outputDir: '/out', baseFilename: 'motion'
};
const filter = (args: string[]) => args[args.indexOf('-vf') + 1];
function normalize(motion: AssemblyPlan['timeline'][number]['motion'], frames = 18, role = 'thumbnail_still') {
  const timeline: AssemblyPlan['timeline'] = [{ sceneIndex: 1, transition: 'cut', durationSeconds: frames / 30, motion }];
  const plan = { timeline } as AssemblyPlan;
  const inputs = [{ ...ctx.inputs[0], role }];
  return filter(buildNormalizeArgs({ ...ctx, inputs }, plan)[0].args);
}

it('resamples moving stills at the export cadence without adding motion to holds or footage', () => {
  for (const direction of ['push-in', 'pull-back'] as const) {
    const vf = normalize(direction);
    expect(vf).toMatch(/fps=30,.*perspective=.*eval=frame/);
    expect(vf).not.toContain('zoompan');
    expect(normalize(direction, 1)).not.toContain('/0');
    expect(normalize(direction, 18, 'broll')).not.toContain('perspective');
  }
  expect(normalize('still')).toBe(normalize(undefined));
  expect(normalize('still')).not.toContain('perspective');
});

const ffmpeg = process.env.FFMPEG_BINARY || 'ffmpeg';
const available = spawnSync(ffmpeg, ['-version'], { timeout: 3000 }).status === 0;

// 18 frames per direction. Inspect only a 192px central patch after the real
// Short crop so no large frame sequence or temporary files are retained.
for (const direction of ['push-in', 'pull-back'] as const) {
  it.skipIf(!available)('keeps the portrait center stable during a ' + direction, () => {
    const frames = 18, size = 192;
    const crop = filter(buildShortExportArgs(ctx, '/work/base.mp4', {
      name: 'Short', aspect: '9:16', width: 1080, height: 1920, fps: 30, bitrateKbps: 8000, audioKbps: 192
    }, 0, 0, frames / 30).args);
    const run = spawnSync(ffmpeg, [
      '-v', 'error', '-filter_threads', '2', '-f', 'lavfi', '-i',
      'color=black:size=1920x1080:duration=1:r=25,drawbox=x=920:y=500:w=80:h=80:color=white:t=fill',
      '-vf', [normalize(direction, frames), crop, 'crop=192:192', 'format=gray'].join(','),
      '-frames:v', String(frames), '-threads', '1', '-f', 'rawvideo', 'pipe:1'
    ], { timeout: 15000, maxBuffer: 1024 * 1024 });
    expect(run.status, run.stderr?.toString() || run.error?.message).toBe(0);
    expect(run.stdout.length).toBe(frames * size * size);
    let previousX = 0, previousY = 0, maxStep = 0;
    const area: number[] = [];
    for (let f = 0; f < frames; f++) {
      let x = 0, y = 0, mass = 0;
      for (let j = 0; j < size * size; j++) {
        const weight = run.stdout[f * size * size + j];
        mass += weight;
        x += weight * (j % size);
        y += weight * Math.floor(j / size);
      }
      expect(mass).toBeGreaterThan(0);
      area.push(mass);
      x /= mass;
      y /= mass;
      if (f) maxStep = Math.max(maxStep, Math.hypot(x - previousX, y - previousY));
      previousX = x;
      previousY = y;
    }
    expect(maxStep).toBeLessThan(0.25);
    const ratio = Math.sqrt(area[frames - 1] / area[0]);
    expect(ratio).toBeCloseTo(direction === 'push-in' ? 1.07 : 1 / 1.07, 2);
  }, 20000);
}
