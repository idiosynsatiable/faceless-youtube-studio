import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runWorkerLoop } from '@/worker/index';
import type { JobOutcome } from '@/worker/types';

const fixture = vi.hoisted(() => ({
  target: 'UCabcdefghijklmnopqrstuv',
  other: 'UCzyxwvutsrqponmlkjihgfe',
  pin: '', saved: '', file: '', master: null as string | null
}));

vi.mock('@/lib/config', () => ({ config: {
  production: { outputMode: 'publish' },
  youtube: { enabled: false },
  autonomy: { enabled: true, publishMode: 'private', uploadShorts: true, shortsPerVideo: 2,
    shortsSpacingHours: 1, targetHandle: '@owner', get targetChannelId() { return fixture.pin; } }
} }));
vi.mock('@/lib/youtube-client-store', () => ({
  youtubeClient: async () => ({ enabled: true, clientId: 'imported-test-client', clientSecret: 'test-value' })
}));
vi.mock('@/lib/crypto-vault', () => ({ decryptSecret: () => 'test-refresh' }));
vi.mock('@/lib/db', () => ({ getPrisma: () => ({
  videoProject: { findUnique: async () => ({ id: 'project', channelId: 'row', userId: 'owner' }) },
  channel: { findUnique: async () => ({ youtubeChannelId: fixture.saved, oauthConnected: true,
    oauthRefreshTokenCipher: 'test', oauthScope: 'https://www.googleapis.com/auth/youtube' }) },
  uploadJob: { findUnique: async () => ({ youtubeVideoId: fixture.master }), upsert: async () => ({}) },
  shortsProject: { findMany: async () => [], create: async () => ({ id: 'short' }) }
}) }));
vi.mock('@/worker/job-hydrator', () => ({ hydrateUploadRequest: async () => ({ ok: true, job: {} }) }));
vi.mock('@/worker/job-runner', () => ({ runAssemblyJob: async () => ({
  status: 'completed', jobId: 'job', log: [],
  outputs: ['YouTube long-form 16:9', 'YouTube Shorts 9:16', 'YouTube Shorts 9:16']
    .map(profile => ({ profile, absolutePath: fixture.file }))
}) }));

beforeEach(async () => {
  fixture.pin = fixture.saved = fixture.target;
  fixture.master = null;
  fixture.file = path.join(await mkdtemp(path.join(tmpdir(), 'worker-pin-')), 'test.mp4');
  await writeFile(fixture.file, 'test media');
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(path.dirname(fixture.file), { recursive: true, force: true });
});

// Exercise the real token refresh, channel verification and resumable upload
// sequence with a local transport. No real tokens or YouTube requests.
async function run(authorized: string[], handle = fixture.target) {
  const transfers: string[] = [];
  const checks: string[] = [];
  let grants = 0;
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const bearer = new Headers(init?.headers).get('authorization') ?? '';
    if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') {
      const body = new URLSearchParams(String(init?.body));
      if (body.get('client_id') !== 'imported-test-client') return new Response(null, { status: 400 });
      return Response.json({ access_token: 'grant-' + (++grants) });
    }
    if (url.pathname === '/youtube/v3/channels') {
      checks.push(bearer);
      const id = url.searchParams.has('mine') ? authorized[grants - 1]
        : url.searchParams.get('forHandle') === '@owner' ? handle : null;
      return Response.json({ items: id ? [{ id }] : [] });
    }
    if (url.pathname === '/upload/youtube/v3/videos' && init?.method === 'POST') {
      transfers.push(bearer);
      return new Response(null, { headers: { location: url.origin + url.pathname + '?upload_id=test' } });
    }
    if (url.searchParams.has('upload_id') && init?.method === 'PUT') return Response.json({ id: 'video-001' });
    throw new Error('Unexpected test request');
  };
  vi.stubGlobal('fetch', transport);
  const results: string[] = [];
  const signal = { aborted: false };
  await runWorkerLoop({ shutdownSignal: signal, log: () => {}, adapter: {
    pop: async () => {
      signal.aborted = true;
      return { kind: 'upload' as const, authorization: 'owner_autopilot' as const, id: 'job',
        enqueuedAt: new Date().toISOString(), videoProjectId: 'project', privacyStatus: 'private' as const };
    },
    ack: async (outcome: JobOutcome) => { results.push(outcome.status); },
    nack: async (_id, reason) => { results.push(reason); },
    close: async () => {}
  } });
  return { transfers, checks, grants, results };
}

it('rejects an absent pin or a project saved under another channel before token refresh', async () => {
  fixture.pin = '';
  expect(await run([])).toMatchObject({ grants: 0, results: ['rejected'] });
  fixture.pin = fixture.target;
  fixture.saved = fixture.other;
  expect(await run([])).toMatchObject({ grants: 0, results: ['rejected'] });
});

it('checks both the handle and the configured ID even when the signed-in channel owns the handle', async () => {
  for (const [mine, handle] of [[fixture.target, fixture.other], [fixture.other, fixture.other]]) {
    expect(await run([mine], handle)).toMatchObject({
      grants: 1, transfers: [], results: ['youtube upload failed: target_channel_unverified']
    });
  }
});

it('checks the actual new access token on the master and on each Short', async () => {
  const calls = await run([fixture.target, fixture.target, fixture.target]);
  expect(calls.transfers).toEqual(['Bearer grant-1', 'Bearer grant-2', 'Bearer grant-3']);
  expect(calls.checks).toEqual(calls.transfers.flatMap(token => [token, token]));
  expect(calls.results).toEqual(['completed']);
});

it('stops on a changed channel after the master and on a Shorts-only retry', async () => {
  expect(await run([fixture.target, fixture.other])).toMatchObject({
    grants: 2, transfers: ['Bearer grant-1'], results: ['rejected']
  });
  fixture.master = 'saved-video';
  expect(await run([fixture.other])).toMatchObject({ grants: 1, transfers: [], results: ['rejected'] });
});
