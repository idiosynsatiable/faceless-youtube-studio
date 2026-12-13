import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient } from 'redis';
import { runProductionTick } from '../src/autonomy/production';
import { approvalFor, readDelivery, readReleasedVideo, submitPrivateUpload } from '../src/autonomy/private-delivery';
import { productionRedis, readProductionActivity } from '../src/autonomy/production-state';
import { config, loadConfig } from '../src/lib/config';
import { uploadReviewPath, type PrivateUploadJob, type UploadAsset } from '../src/lib/autopilot-upload-input';
import { deliverPrivateVideo } from '../src/worker/autopilot-delivery';
import { runWorkerLoop } from '../src/worker/index';
import { createRedisQueueAdapter } from '../src/worker/queue';

async function main() {
  const url = process.env.AUTONOMY_SMOKE_REDIS_URL ?? 'redis://127.0.0.1:6379/8';
  const root = await fs.mkdtemp(path.join(tmpdir(), 'faceless-autonomy-'));
  const redis = createClient({ url });
  redis.on('error', (error) => console.error(error.message));
  await redis.connect();
  const existing = await redis.dbSize();
  assert.equal(existing, 0, 'The autonomy smoke needs an empty, isolated Redis database.');
  const options = loadConfig();
  options.autonomy.enabled = true;
  options.autonomy.minSourceCount = 2;
  options.autonomy.shortsPerVideo = 2;
  options.production.firecrawlKey = 'fixture';
  options.production.outputMode = 'render';
  options.production.voice = 'offline';
  options.production.design = 'images';
  options.production.runwayKey = 'fixture';
  options.production.maxVideoClips = 1;
  options.ai.enabled = true;
  options.redisUrl = url;

  const ffmpeg = process.env.FFMPEG_BINARY ?? '/usr/bin/ffmpeg';
  const ffprobe = process.env.FFPROBE_BINARY ?? '/usr/bin/ffprobe';
  const video = await fs.readFile(await fixture('reference.mp4', [
    '-f', 'lavfi', '-i', 'color=c=lime:s=640x360:r=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'
  ]));
  const image = await fs.readFile(await fixture('reference.png', [
    '-f', 'lavfi', '-i', 'color=c=red:s=640x360', '-frames:v', '1', '-threads', '1'
  ]));

  async function fixture(name: string, args: string[]) {
    const file = path.join(root, name);
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', ...args, file]);
    return file;
  }

  const sources = [
    'The planetarium mounted its new telescope on an open viewing terrace for evening visitors.',
    'Educators will use a light model so families can compare the apparent phases of the Moon.',
    'The astronomy program includes a hands-on demonstration explaining why the same object looks different from several positions.'
  ];
  const pages = [
    { title: 'Planetarium announcement', url: 'https://science-museum.org/announcements/terrace', publisher: 'science-museum.org', description: sources[0], text: sources[0] + ' The outdoor structure was built over the entrance hall and has a separate staircase near the visitor desk.' },
    { title: 'Guide to the Moon exhibit', url: 'https://city-science.org/visit/lunar-phases', publisher: 'city-science.org', description: sources[1], text: sources.slice(1).join(' ') }
  ];
  const episode = {
    title: 'What a terrace telescope can teach us about the Moon',
    description: 'A visit to a new telescope exhibit, with a hands-on way to think about the phases of the Moon.',
    thumbnailText: 'The Moon up close',
    shorts: [2, 4],
    scenes: [
      { heading: 'The open terrace', motion: 'push-in', claimIds: ['C1'], visual: 'A telescope on a stylized rooftop at night', narration: 'A new telescope is waiting on an open terrace at the planetarium. Evening visitors can look up together. Before we peek through the telescope, imagine looking at the same object from different places around a room.' },
      { heading: 'The light model', motion: 'pull-back', claimIds: ['C2'], visual: 'A round model with a single warm lamp and arrows', narration: 'Here is the light model that educators will use to compare the phases of the Moon. See the round object next to the lamp. Move your imaginary seat and think about what part of it you can see.' },
      { heading: 'Try a new angle', motion: 'push-in', claimIds: ['C3'], visual: 'Simple overhead diagram with different viewing seats', narration: 'The hands-on demonstration lets visitors compare views of the same object from several positions. Think about how slowly you might circle it to see what changes. Try looking at it from another angle before looking back at the telescope.' },
      { heading: 'A question to take home', motion: 'still', claimIds: ['C2', 'C3'], visual: 'Simple luminous circle over an open notebook', narration: 'Next time you look up, remember the light model and the different seats around it. What seems different when you move even though the object stays the same? That question is the observation the museum demonstration invites you to make.' }
    ]
  };
  let asks = 0;
  let images = 0;
  let clips = 0;
  let time = new Date();
  let discoveryAvailable = true;
  const evidenceQueries: string[] = [];
  const deps = {
    options,
    inputRoot: path.join(root, 'inputs'),
    now: () => time,
    search: async (query: string, params: { evidence?: boolean }) => {
      if (params.evidence) {
        evidenceQueries.push(query);
        return evidenceQueries.length === 1
          ? [pages[0], { ...pages[0], url: 'https://mirror-news.org/news/terrace', publisher: 'mirror-news.org' }]
          : [pages[1]];
      }
      assert.ok(query.length > 0);
      return discoveryAvailable ? pages.map(({ text: _text, ...page }) => page) : [];
    },
    demand: async () => [],
    ask: async (prompt: string) => {
      asks++;
      if (prompt.startsWith('Select timely')) return { candidates: [{
        topic: 'The planetarium Moon telescope exhibit', lane: 'family',
        angle: 'How the new terrace telescope turns the phases into a hands-on question',
        audience: 'uncertain', signalIds: ['S4-1', 'S4-2'], demandVideoIds: ['invented'], relevance: 95, timeliness: 94
      }] };
      if (prompt.startsWith('Extract three')) {
        return { claims: [
          ...sources.map((claim, index) => ({ claim, evidence: claim, sourceId: index === 0 ? 'P1' : 'P2' })),
          { claim: 'This invented quote must never be printed.', evidence: 'This invented quote must never be printed.', sourceId: 'P2' }
        ] };
      }
      if (prompt.startsWith('Write an original')) {
        return prompt.includes('Review findings:') ? episode : { ...episode, thumbnailText: 'The Moon doubled in size' };
      }
      if (prompt.startsWith('Independently fact-check')) {
        const sections = ['title', 'description', 'thumbnail', ...episode.scenes.map((_, index) => `scene-${index + 1}`)];
        return { sections: sections.map((section) => {
          const supported = section !== 'thumbnail' || !prompt.includes('The Moon doubled in size');
          return { section, supported, issues: supported ? [] : ['The excerpts do not support the size claim.'] };
        }), audienceSafe: true, originalVisuals: true };
      }
      throw new Error('Unexpected editorial prompt');
    },
    image: async () => { images++; if (images === 3) throw new Error('Image provider unavailable for this shot'); return image; },
    animate: async () => { clips++; return video; }
  };

  let worker: Promise<void> | undefined;
  let app: ReturnType<typeof spawn> | undefined;
  const quit = { aborted: false };
  const exports = path.join(root, 'exports');
  try {
    const thin = await runProductionTick(deps);
    assert.equal(thin.status, 'skipped');
    const postponed = await readProductionActivity(url);
    assert.equal(postponed.research.length, 1);
    assert.equal(postponed.research[0].issue, 'insufficient_publications');
    assert.equal(postponed.research[0].progress.publishers, 1);
    assert.equal(postponed.research[0].sources.length, 1);
    assert.equal(postponed.research[0].attempts, 1);
    assert.ok(postponed.research[0].nextCheckAt);
    assert.equal(await redis.lLen('faceless:jobs:upload'), 0);
    assert.equal(images, 0);
    assert.equal(clips, 0);
    discoveryAvailable = false;
    assert.match((await runProductionTick(deps)).reason || '', /waiting for their next research pass/);
    assert.equal(evidenceQueries.length, 1);

    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const address = socket.address();
    assert.ok(address && typeof address === 'object');
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    const password = randomBytes(24).toString('base64url');
    const origin = `http://127.0.0.1:${address.port}`;
    app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1'], {
      env: { ...process.env, PORT: String(address.port), REDIS_URL: url, STUDIO_ACCESS_PASSWORD: password, WORKER_OUTPUT_ROOT: exports, NEXT_PUBLIC_APP_URL: origin },
      stdio: 'ignore'
    });
    const header = { Authorization: `Basic ${Buffer.from(`owner:${password}`).toString('base64')}` };
    let health = false;
    for (let i = 0; i < 30 && !health; i++) {
      if (app.exitCode !== null) throw new Error(`Studio server exited with code ${app.exitCode}`);
      health = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false);
      if (!health) await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(health);
    assert.equal((await fetch(origin + '/autopilot')).status, 401);
    const waitingDashboard = await fetch(origin + '/autopilot', { headers: header });
    assert.equal(waitingDashboard.status, 200);
    const waitingHtml = await waitingDashboard.text();
    assert.match(waitingHtml, /Needs independent sources/);
    assert.match(waitingHtml, /Eligible to retry/);
    assert.ok(waitingHtml.includes(pages[0].url));

    time = new Date(postponed.research[0].nextCheckAt);
    const result = await runProductionTick(deps);
    assert.equal(evidenceQueries.length, 2);
    assert.match(evidenceQueries[1], /official announcement.*independent coverage/);
    assert.notEqual(evidenceQueries[0], evidenceQueries[1]);
    assert.equal(result.status, 'queued', JSON.stringify(result));
    assert.equal((await readProductionActivity(url)).research.length, 0);
    assert.equal(asks, 6);
    assert.equal(images, 4);
    assert.equal(clips, 1);
    const pending = await runProductionTick(deps);
    assert.equal(pending.status, 'skipped');
    assert.match(pending.reason || '', /previous episode/);
    assert.equal(images, 4, 'cadence must stop new media work before calling providers');

    const inputs = path.join(root, 'inputs');
    worker = runWorkerLoop({
      adapter: createRedisQueueAdapter(url), shutdownSignal: quit,
      config: { inputsAllowlist: [inputs], outputsRoot: exports, ffmpegBinary: ffmpeg, ffprobeBinary: ffprobe, concurrency: 1, jobTimeoutMs: 90_000 },
      log: () => {}
    });
    const deadline = Date.now() + 150_000;
    let completed;
    while (Date.now() < deadline) {
      const state = (await readProductionActivity(url)).episodes[0];
      if (state?.status === 'failed' || state?.status === 'rejected') {
        const raw = await redis.hGet('faceless:jobs:result', state.jobId);
        throw new Error(raw ?? state.error);
      }
      if (state?.status === 'completed') { completed = state; break; }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.ok(completed, 'autonomous render timed out');
    assert.equal(completed.lane, 'family');
    assert.equal(completed.audience, 'uncertain');
    assert.equal(completed.sources.length, 2);
    assert.equal(completed.coverage?.claimCount, 3);
    assert.equal(completed.coverage?.publisherCount, 2);
    assert.deepEqual(completed.coverage?.rows[3].claimIds, ['C2', 'C3']);
    assert.deepEqual(completed.editorial, { sections: 7, revised: true });
    assert.equal(completed.quality?.passed, true);
    assert.deepEqual(completed.design, { images: 3, clips: 1 });
    const exportsByName = new Map(completed.outputs.map((item) => [item.profile, item]));
    const master = exportsByName.get('YouTube long-form 16:9');
    const short = exportsByName.get('YouTube Short 1 9:16');
    const second = exportsByName.get('YouTube Short 2 9:16');
    const thumb = exportsByName.get('Thumbnail still');
    const captions = exportsByName.get('Caption track');
    const notes = exportsByName.get('Production notes');
    const quality = exportsByName.get('Quality report');
    assert.ok(master && short && second && thumb && captions && notes && quality);
    const receipt = JSON.parse(await fs.readFile(quality.absolutePath, 'utf8'));
    assert.equal(receipt.passed, true);
    assert.ok(receipt.checks.every((item: { sha256?: string }) => /^[a-f0-9]{64}$/.test(item.sha256 ?? '')));
    function streams(filename: string) {
      return JSON.parse(execFileSync(ffprobe,
        ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height', '-of', 'json', filename], { encoding: 'utf8' })).streams;
    }
    assert.deepEqual(streams(master.absolutePath).map((track: { codec_name: string }) => track.codec_name), ['h264', 'aac']);
    assert.ok(streams(short.absolutePath).some((track: { width: number; height: number }) => track.width === 1080 && track.height === 1920));
    assert.ok(streams(thumb.absolutePath).some((track: { width: number; height: number }) => track.width === 1280 && track.height === 720));
    const sample = (file: string) => execFileSync(ffmpeg, ['-v', 'error', '-ss', '1', '-i', file, '-frames:v', '1',
      '-vf', 'crop=2:2:(iw-2)/2:(ih-2)/2', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:']);
    const masterColor = sample(master.absolutePath);
    const firstShortColor = sample(short.absolutePath);
    assert.ok(masterColor[1] > 210 && masterColor[0] < 30, 'master starts with the supplied motion clip');
    assert.ok(firstShortColor[0] > 210 && firstShortColor[1] < 30, 'first Short starts at its selected scene, not the opener');
    assert.match(await fs.readFile(captions.absolutePath, 'utf8'), /A new telescope is waiting/);
    const report = await fs.readFile(notes.absolutePath, 'utf8');
    assert.match(report, /https:\/\/science-museum\.org/);
    assert.match(report, /Proposed audience · uncertain/);
    assert.doesNotMatch(report, /invented quote/);
    assert.match(report, /YouTube chapters\n00:00 The open terrace/);
    const dashboard = await fetch(origin + '/autopilot', { headers: header });
    assert.equal(dashboard.status, 200);
    const html = await dashboard.text();
    assert.ok(html.includes(episode.title));
    assert.ok(html.includes('Production notes'));
    assert.ok(html.includes('Export checks passed'));
    assert.ok(html.includes('YouTube channel'));
    assert.doesNotMatch(html, /Needs independent sources/);
    const downloadPath = '/api/render/files?path=' + encodeURIComponent(path.relative(exports, notes.absolutePath));
    const notesResponse = await fetch(origin + downloadPath, { headers: header });
    assert.equal(notesResponse.status, 200);
    assert.equal(await notesResponse.text(), report);
    const review = await fetch(origin + uploadReviewPath(completed.jobId, 'master'), { headers: header });
    assert.equal(review.status, 200);
    const reviewHtml = await review.text();
    assert.match(reviewHtml, /Review private upload/);
    assert.ok(reviewHtml.includes(pages[0].url));
    const noApproval = await fetch(origin + '/api/autopilot/upload', {
      method: 'POST', headers: header, body: new URLSearchParams({ renderId: completed.jobId })
    });
    assert.equal(noApproval.status, 403);
    const missingDeclarations = await fetch(origin + '/api/autopilot/upload', {
      method: 'POST', headers: { ...header, Origin: origin }, body: new URLSearchParams({ renderId: completed.jobId })
    });
    assert.equal(missingDeclarations.status, 400);

    quit.aborted = true;
    await worker;
    worker = undefined;
    await verifyPrivateDelivery(url, exports, completed.jobId, ffmpeg);
    console.log('Autonomous smoke passed: evidence retries, original media, master and Shorts, release checks, owner review, private YouTube transfer, and safe retry handling. YouTube and media providers used fixtures.');
  } finally {
    quit.aborted = true;
    if (app?.exitCode === null) {
      app.kill('SIGTERM');
      await once(app, 'exit');
    }
    await worker;
    await redis.quit();
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function verifyPrivateDelivery(redisUrl: string, outputsRoot: string, renderId: string, ffmpeg: string) {
  const client = productionRedis(redisUrl);
  const queue = createRedisQueueAdapter(redisUrl);
  await client.connect();
  try {
    Object.assign(config.youtube, { enabled: true, clientId: 'fixture-client', clientSecret: 'local-test-value' });
    const channelId = 'UCabcdefghijklmnopqrstuv';
    let permission = true;
    let interrupt = false;
    let expectedSha = '';
    let transfers = 0;
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(input.toString());
      if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture-access' });
      if (url.pathname === '/youtube/v3/channels') {
        const id = !permission && url.searchParams.has('mine') ? 'UCwrongchannel01234567890' : channelId;
        return Response.json({ items: [{ id, snippet: { title: 'Fixture channel' } }] });
      }
      assert.equal(url.pathname, '/upload/youtube/v3/videos');
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        assert.equal(body.status.privacyStatus, 'private');
        assert.equal(body.status.selfDeclaredMadeForKids, true);
        assert.equal(body.status.containsSyntheticMedia, false);
        assert.match(body.snippet.description, /https:\/\/science-museum\.org/);
        return new Response(null, { headers: { Location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=fixture' } });
      }
      assert.equal(init?.method, 'PUT');
      const requestHeaders = new Headers(init.headers);
      assert.equal(requestHeaders.get('Authorization'), 'Bearer fixture-access');
      if (requestHeaders.has('Content-Range')) return new Response(null, { status: 308 });
      transfers++;
      assert.ok(Buffer.isBuffer(init?.body));
      assert.equal(createHash('sha256').update(init.body).digest('hex'), expectedSha);
      if (interrupt) throw new Error('fixture lost response');
      return Response.json({ id: 'testVideo01' });
    };
    async function makeJob(asset: UploadAsset): Promise<PrivateUploadJob> {
      const video = await readReleasedVideo(client, renderId, asset, outputsRoot);
      assert.ok(video);
      expectedSha = video.sha256;
      return { id: randomUUID(), kind: 'autopilot-private-upload', enqueuedAt: new Date().toISOString(),
        renderId, asset, channelId, approval: approvalFor(video, channelId), madeForKids: true, containsSyntheticMedia: false };
    }
    async function consume(job: PrivateUploadJob) {
      const queued = await queue.pop(1000);
      assert.deepEqual(queued, job);
      const outcome = await deliverPrivateVideo(job, { inputsAllowlist: [], outputsRoot, ffmpegBinary: ffmpeg, jobTimeoutMs: 90_000, concurrency: 1 },
        { redisUrl, fetch: transport, refreshToken: async () => 'fixture-refresh' });
      await queue.ack(outcome);
      return outcome;
    }
    const master = await makeJob('master');
    const raced = await Promise.all([submitPrivateUpload(client, master), submitPrivateUpload(client, master)]);
    assert.equal(raced.filter(Boolean).length, 1);
    assert.equal((await consume(master)).status, 'completed');
    assert.equal((await readDelivery(client, renderId, 'master'))?.videoId, 'testVideo01');
    assert.equal(await submitPrivateUpload(client, master), false);
    assert.equal(transfers, 1);

    permission = false;
    const short = await makeJob('short-1');
    assert.equal(await submitPrivateUpload(client, short), true);
    assert.equal((await consume(short)).status, 'rejected');
    assert.equal((await readDelivery(client, renderId, 'short-1'))?.state, 'retryable');
    assert.equal(transfers, 1);

    permission = true;
    interrupt = true;
    const retry = await makeJob('short-1');
    assert.equal(await submitPrivateUpload(client, retry), true);
    assert.equal((await consume(retry)).status, 'rejected');
    assert.equal((await readDelivery(client, renderId, 'short-1'))?.state, 'needs_review');
    assert.equal(await submitPrivateUpload(client, retry), false);
    assert.equal(transfers, 2);
  } finally {
    await queue.close();
    await client.quit();
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
