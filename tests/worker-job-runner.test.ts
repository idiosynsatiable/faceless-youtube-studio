import { describe, expect, it, vi } from 'vitest';
import { runAssemblyJob } from '@/worker/job-runner';
import { planVideoAssembly } from '@/lib/video-assembler';
import type { AssemblyJob, WorkerConfig } from '@/worker/types';
import type { SpawnFn } from '@/worker/spawn';

const config: WorkerConfig = {
  inputsAllowlist: ['/srv/inputs'],
  outputsRoot: '/srv/exports',
  ffmpegBinary: '/usr/bin/ffmpeg',
  jobTimeoutMs: 60_000,
  concurrency: 1
};

const plan = planVideoAssembly({
  title: 'Index funds explained',
  durationMinutes: 8,
  shortsCount: 2,
  storyboardScenes: 6,
  style: 'cinematic-clean'
});

function buildJob(overrides: Partial<AssemblyJob> = {}): AssemblyJob {
  return {
    id: 'job-1',
    scope: { userId: 'user1', projectId: 'proj1', baseFilename: 'index-funds-explained' },
    plan,
    inputs: [
      { path: '/srv/inputs/user1/proj1/scene1.mp4', role: 'broll', license: 'creator-owned' },
      { path: '/srv/inputs/user1/proj1/narration.wav', role: 'narration', license: 'creator-owned' }
    ],
    enqueuedAt: new Date().toISOString(),
    ...overrides
  };
}

function noopFs() {
  return {
    mkdir: vi.fn(async () => {}),
    writeFile: vi.fn(async () => {})
  };
}

describe('worker job runner', () => {
  it('rejects inputs outside the allowlist before spawning anything', async () => {
    const job = buildJob({
      inputs: [{ path: '/etc/passwd', role: 'broll', license: 'creator-owned' }]
    });
    const spawnFn = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
    const fsImpl = noopFs();
    const outcome = await runAssemblyJob(job, { config, spawn: spawnFn, fsImpl });
    expect(outcome.status).toBe('rejected');
    expect(outcome.errorCategory).toBe('invalid_input_path');
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('keeps generated assets inside the current render scratch directory', async () => {
    const scratch = '/srv/exports/_work/script-Z456ab';
    const spawn = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
    const run = (directory: string, license = 'studio-generated') => runAssemblyJob(buildJob({
      inputs: [{ path: directory + '/card.png', role: 'thumbnail_still', license }]
    }), { config, generatedDir: scratch, spawn, fsImpl: noopFs() });
    expect((await run(scratch, 'operator-attested')).status).toBe('rejected');
    expect((await run('/srv/exports/_work/script-Z456ac')).status).toBe('rejected');
    expect((await run('/srv/inputs')).status).toBe('rejected');
    expect(spawn).not.toHaveBeenCalled();
    expect((await run(scratch)).status).toBe('completed');
  });

  it('runs every planned stage and reports the actual export set', async () => {
    const job = buildJob();
    const spawnFn: SpawnFn = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
    const fsImpl = noopFs();
    const outcome = await runAssemblyJob(job, { config, spawn: spawnFn, fsImpl });
    expect(outcome.status).toBe('completed');

    const baseExportCount = plan.exportProfiles.filter((profile) => profile.aspect !== '9:16').length;
    const exportCount = baseExportCount + plan.shortClips.length;
    // Timeline renderer: one normalization per scene, then concat, audio mux, and exports.
    const expectedSpawnCount = plan.timeline.length + 1 + 1 + exportCount;
    expect(spawnFn).toHaveBeenCalledTimes(expectedSpawnCount);
    expect(outcome.outputs.length).toBe(exportCount);
    expect(outcome.outputs.filter((output) => output.profile.startsWith('YouTube Short '))).toHaveLength(plan.shortClips.length);
  });

  it('propagates a non-zero ffmpeg exit code as a failed outcome', async () => {
    const job = buildJob();
    let calls = 0;
    const spawnFn: SpawnFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return { code: 0, stdout: '', stderr: '' };
      return { code: 137, stdout: '', stderr: 'SIGKILL on stage 2' };
    });
    const fsImpl = noopFs();
    const outcome = await runAssemblyJob(job, { config, spawn: spawnFn, fsImpl });
    expect(outcome.status).toBe('failed');
    expect(outcome.errorCategory).toBe('ffmpeg_failed');
    expect(outcome.errorMessage).toContain('exited with code 137');
  });

  it('all spawned arguments are arrays of plain strings (no shell metachars)', async () => {
    const job = buildJob();
    const captured: string[][] = [];
    const spawnFn: SpawnFn = vi.fn(async (cmd, args) => {
      expect(cmd).toBe('/usr/bin/ffmpeg');
      captured.push(args);
      return { code: 0, stdout: '', stderr: '' };
    });
    const fsImpl = noopFs();
    await runAssemblyJob(job, { config, spawn: spawnFn, fsImpl });
    const SHELL = [';', '|', '&', '`', '$', '<', '>', '"'];
    for (const args of captured) {
      for (const a of args) {
        for (const ch of SHELL) {
          expect(a.includes(ch)).toBe(false);
        }
      }
    }
  });
});
