import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createClient } from 'redis';

const root = await mkdtemp(path.join(tmpdir(), 'faceless-studio-smoke-'));
const portProbe = createServer().listen(0, '127.0.0.1');
await once(portProbe, 'listening');
const { port } = portProbe.address();
await new Promise((resolve) => portProbe.close(resolve));

const password = randomBytes(24).toString('base64url');
const authorization = `Basic ${Buffer.from(`owner:${password}`).toString('base64')}`;
const origin = `http://127.0.0.1:${port}`;
const ffmpeg = process.env.FFMPEG_BINARY ?? '/usr/bin/ffmpeg';
const ffprobe = process.env.FFPROBE_BINARY ?? path.join(path.dirname(ffmpeg), 'ffprobe');
const env = {
  ...process.env,
  PORT: String(port),
  STUDIO_ACCESS_PASSWORD: password,
  REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  FFMPEG_BINARY: ffmpeg,
  FFPROBE_BINARY: ffprobe,
  WORKER_INPUT_ALLOWLIST: path.join(root, 'inputs'),
  WORKER_OUTPUT_ROOT: path.join(root, 'exports'),
  AUTONOMY_ENABLED: 'false', AUTONOMY_OUTPUT_MODE: 'render'
};

const redis = createClient({ url: env.REDIS_URL, socket: { reconnectStrategy: false } });
redis.on('error', (error) => console.error(error.message));
const logs = [];
const studio = spawn('bash', ['scripts/start-studio.sh'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
for (const stream of [studio.stdout, studio.stderr]) {
  stream.on('data', (chunk) => {
    logs.push(chunk.toString());
    if (process.env.STUDIO_SMOKE_VERBOSE === '1') process.stdout.write(chunk);
  });
}

function studioFetch(endpoint, options = {}) {
  return fetch(origin + endpoint, {
    ...options,
    headers: { Authorization: authorization, ...options.headers },
    signal: AbortSignal.timeout(8000)
  });
}

async function waitFor(check, timeout) {
  const deadline = Date.now() + timeout;
  do {
    if (studio.exitCode !== null) throw new Error(`Studio exited with code ${studio.exitCode}.`);
    const result = await check();
    if (result) return result;
    await wait(300);
  } while (Date.now() < deadline);
  throw new Error('Studio smoke timed out.');
}

function inspect(file) {
  return JSON.parse(execFileSync(ffprobe, [
    '-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height:format=duration', '-of', 'json', file
  ], { encoding: 'utf8' }));
}

async function render(input) {
  const response = await studioFetch('/api/render/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  });
  assert.equal(response.status, 202, await response.clone().text());
  const { job } = await response.json();
  return waitFor(async () => {
    const result = await studioFetch(`/api/render/jobs/${job.id}`);
    assert.equal(result.status, 200, await result.clone().text());
    const data = await result.json();
    if (['queued', 'running'].includes(data.status)) return;
    assert.equal(data.status, 'completed', JSON.stringify(data));
    return data.outcome.outputs;
  }, 150_000);
}

async function download(output, filename) {
  assert(output?.downloadUrl);
  const response = await studioFetch(output.downloadUrl);
  assert.equal(response.status, 200, await response.clone().text());
  const bytes = Buffer.from(await response.arrayBuffer());
  assert(bytes.length > 0);
  const file = path.join(root, filename);
  await writeFile(file, bytes);
  return file;
}

try {
  await redis.connect();
  await waitFor(() => fetch(origin + '/api/health', { signal: AbortSignal.timeout(3000) }).then((response) => response.ok).catch(() => false), 45_000);
  assert.equal((await fetch(origin + '/studio')).status, 401);
  assert.equal((await fetch(origin + '/api/render/ready')).status, 401);
  await waitFor(async () => {
    const response = await studioFetch('/api/render/ready');
    return response.ok && (await response.json()).state === 'ready';
  }, 20_000);
  const heartbeat = await fetch(origin + '/api/health?check=quick-cut');
  assert.deepEqual(await heartbeat.json(), { service: 'faceless-youtube-studio', active: true, worker: true });
  assert.equal(heartbeat.headers.get('access-control-allow-origin'), 'https://faceless-studio.idiosynsatiable.chatgpt.site');
  const studioPage = await studioFetch('/studio');
  assert.equal(studioPage.status, 200);
  const studioHtml = await studioPage.text();
  assert.match(studioHtml, /Narration script/);
  assert.match(studioHtml, /href="\/local-studio\/index.html"/);
  const quickCut = await studioFetch('/local-studio/index.html');
  assert.equal(quickCut.status, 200);
  assert.match(await quickCut.text(), /<h1>Quick Cut<\/h1>/);
  for (const asset of ['studio.js', 'studio.css']) {
    const response = await studioFetch('/local-studio/' + asset);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length > 0);
  }
  assert.equal((await studioFetch('/api/render/jobs', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);

  // The second run must verify the first render, even with a fresh checker process.
  for (const expected of [/Volume receipt saved/, /Redis and persisted media matched/]) {
    const output = execFileSync(process.execPath, ['scripts/check-render-service.mjs'], { env, timeout: 350000, encoding: 'utf8' });
    assert.match(output, expected);
  }
  const workspace = `workspace-${randomBytes(6).toString('hex')}`;
  const scriptInputs = {
    userId: workspace, projectId: 'script-project', title: 'The winter night sky',
    script: 'In winter, watch how the brightest stars form recognizable patterns. Start with Orion and find the three bright stars in its belt. Try a dark location, look up, and give your eyes time to adjust. With a simple map, you can spot the same pattern again tomorrow.',
    storyboardScenes: 3, shortsCount: 1, shortDurationSeconds: 15
  };
  const inputs = path.join(env.WORKER_INPUT_ALLOWLIST, workspace, scriptInputs.projectId);
  await mkdir(inputs, { recursive: true });
  await chmod(inputs, 0o555);
  const outputs = await render(scriptInputs).finally(() => chmod(inputs, 0o755));
  assert.deepEqual(await readdir(inputs), []);
  assert.ok(!(await readdir(path.join(env.WORKER_OUTPUT_ROOT, '_work'))).some(name => name.startsWith('script-')));
  assert.equal(outputs.length, 5);

  const master = outputs.find((entry) => entry.profile === 'YouTube long-form 16:9');
  const full = inspect(await download(master, 'full.mp4'));
  assert(full.streams.some((stream) => stream.codec_name === 'h264' && stream.width === 1920 && stream.height === 1080));
  assert(full.streams.some((stream) => stream.codec_name === 'aac'));
  assert(Number(full.format.duration) > 15);
  const short = inspect(await download(outputs.find((entry) => entry.profile === 'YouTube Short 1 9:16'), 'short.mp4'));
  assert(short.streams.some((stream) => stream.width === 1080 && stream.height === 1920));
  assert(Math.abs(Number(short.format.duration) - 15) < 0.2);
  const captions = await download(outputs.find((entry) => entry.profile === 'Caption track'), 'captions.srt');
  assert.match(await readFile(captions, 'utf8'), /In winter, watch how/);
  const thumbnail = inspect(await download(outputs.find((entry) => entry.profile === 'Thumbnail still'), 'thumbnail.jpg'));
  assert(thumbnail.streams.some((stream) => stream.width === 1280 && stream.height === 720));

  const preview = await studioFetch(`${master.downloadUrl}&preview=1`, { headers: { Range: 'bytes=0-1023' } });
  assert.equal(preview.status, 206);
  assert.equal((await preview.arrayBuffer()).byteLength, 1024);
  assert.equal((await studioFetch(master.downloadUrl, { headers: { Range: 'bytes=999999999-' } })).status, 416);
  assert.equal((await fetch(origin + master.downloadUrl)).status, 401);

  const still = path.join(root, 'still.png');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=purple:s=320x180', '-frames:v', '1', '-threads', '1', still]);
  const form = new FormData();
  form.set('userId', workspace);
  form.set('projectId', 'asset-project');
  form.set('file', new Blob([await readFile(still)], { type: 'image/png' }), 'still.png');
  const upload = await studioFetch('/api/assets/upload', { method: 'POST', body: form });
  assert.equal(upload.status, 200, await upload.text());
  const manualOutputs = await render({
    userId: workspace, projectId: 'asset-project', title: 'Uploaded still',
    durationMinutes: 1, storyboardScenes: 1, shortsCount: 0
  });
  assert.equal(manualOutputs.length, 3);
  const manual = inspect(await download(manualOutputs.find((entry) => entry.profile === 'YouTube long-form 16:9'), 'manual.mp4'));
  assert(Math.abs(Number(manual.format.duration) - 60) < 0.2);

  // Check a direct request and jobs persisted before changing to review mode.
  for (const privacyStatus of ['private', 'public', 'unlisted']) {
    const payload = { authorization: 'user_confirmed', videoProjectId: 'old-job', privacyStatus,
      scheduledAt: '2099-01-01T00:00:00Z' };
    const response = await studioFetch('/api/uploads/publish', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).reason, 'review_required');
    const id = 'legacy-' + randomBytes(8).toString('hex');
    await redis.rPush('faceless:jobs:upload', JSON.stringify({
      ...payload, kind: 'upload', id, enqueuedAt: new Date().toISOString()
    }));
    await waitFor(async () => {
      const value = await redis.hGet('faceless:jobs:result', id);
      if (!value) return;
      const result = JSON.parse(value);
      assert.equal(result.status, 'rejected');
      assert.match(result.errorMessage, /Review the finished export/);
      return true;
    }, 20_000);
  }
  const jobId = `policy-${randomBytes(8).toString('hex')}`;
  await redis.rPush('faceless:jobs:upload', JSON.stringify({
    kind: 'upload', id: jobId, videoProjectId: 'policy-check', authorization: 'owner_autopilot',
    privacyStatus: 'private', enqueuedAt: new Date().toISOString()
  }));
  await waitFor(async () => {
    const value = await redis.hGet('faceless:jobs:result', jobId);
    if (!value) return;
    const result = JSON.parse(value);
    assert.equal(result.status, 'rejected');
    assert.match(result.errorMessage, /Autopilot is disabled/);
    return true;
  }, 20_000);

  console.log('Studio smoke passed: owner access, worker readiness, read-only inputs, script narration, 1080p master, vertical Short, timed captions, thumbnail, ranged preview, uploaded-still render, and autopilot policy.');
} catch (error) {
  console.error(logs.join('').slice(-12000));
  throw error;
} finally {
  if (studio.exitCode === null) {
    studio.kill('SIGTERM');
    await Promise.race([once(studio, 'exit'), wait(6000, undefined, { ref: false })]);
    if (studio.exitCode === null) studio.kill('SIGKILL');
  }
  if (redis.isOpen) await redis.quit();
  await rm(root, { recursive: true, force: true });
}
