// Runs inside the Studio container. The optional archive search requires an explicit short-lived deadline.
// The volume receipt prevents another render on restart and verifies the exact bytes again.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const { STUDIO_ACCESS_PASSWORD: password, WORKER_OUTPUT_ROOT: root, PORT = '3000' } = process.env;
assert(password && password.length >= 16 && root && /^\d{1,5}$/.test(PORT), 'Missing local Studio settings');
const origin = 'http://127.0.0.1:' + PORT;
const authorization = 'Basic ' + Buffer.from('owner:' + password).toString('base64');
const receipt = path.join(root, '.studio-verification-v1.json');
async function save(value) {
  const next = receipt + '.' + randomUUID();
  await writeFile(next, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  await rename(next, receipt);
}
function local(route, opts = {}, auth = true) {
  const url = new URL(route, origin);
  assert(url.origin === origin && url.pathname.startsWith('/api/render/'));
  return fetch(url, { ...opts, redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { ...opts.headers, ...(auth ? { authorization } : {}) } });
}
async function waitFor(probe, timeout) {
  const deadline = Date.now() + timeout;
  do {
    const result = await probe();
    if (result) return result;
    await sleep(1200);
  } while (Date.now() < deadline);
  throw new Error('timeout');
}
let stage = 'worker heartbeat';
try {
  await waitFor(async () => {
    const res = await local('/api/render/ready').catch(() => null);
    return res?.ok && (await res.json()).state === 'ready';
  }, 90000);
  stage = 'owner access';
  assert.equal((await local('/api/render/ready', {}, false)).status, 401);
  // Verify the owner connection page from inside the service. Do not send an
  // API key, contact Firecrawl, or log any authorization or grant material.
  if (process.env.NEXT_PUBLIC_APP_URL?.startsWith('https://')) {
    stage = 'Firecrawl owner access';
    const link = '/api/firecrawl';
    const read = (route, owner) => fetch(origin + route, {
      headers: owner ? { authorization } : {}, redirect: 'error', signal: AbortSignal.timeout(12000)
    });
    assert.equal((await read(link, false)).status, 401);
    assert.equal((await read('/settings/firecrawl', false)).status, 401);
    const meta = await read(link + '/client', false);
    const publicOrigin = new URL(process.env.NEXT_PUBLIC_APP_URL).origin;
    assert.equal((await meta.json()).client_id, publicOrigin + link + '/client');
    const state = await (await read(link, true)).json();
    assert(state.ok && ['key','oauth','environment','none'].includes(state.connection.kind));
    assert.deepEqual(Object.keys(state.connection).sort(), ['checkedAt','kind','planCredits','remainingCredits']);
    assert.equal((await read('/settings/firecrawl', true)).status, 200);
    const challenge = await fetch(origin + link + '/start', {
      method: 'POST', redirect: 'manual', headers: { authorization, Origin: publicOrigin }, signal: AbortSignal.timeout(12000)
    });
    assert.equal(challenge.status, 303);
    const target = new URL(challenge.headers.get('location'));
    assert.equal(target.origin, 'https://www.firecrawl.dev');
    assert.equal(target.searchParams.get('redirect_uri'), publicOrigin + link + '/callback');
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
    stage = 'research topics';
    const manual = '/api/research/topic';
    assert.equal((await read('/autopilot', false)).status, 401);
    const panel = await read('/autopilot', true);
    assert.equal(panel.status, 200);
    const panelHtml = await panel.text();
    assert(panelHtml.includes('Research topics') && panelHtml.includes('Gold mining in Alabama') &&
      panelHtml.includes('Custom search') && panelHtml.includes('All time'));
    const topicSearch = (withOwner) => fetch(origin + manual, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(58000),
      headers: { ...(withOwner ? {authorization} : {}), Origin: publicOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'gold-alabama' })
    });
    assert.equal((await topicSearch(false)).status, 401);
    console.log('[studio-check] PASS custom research, all-time topic browser and owner access');
    // Explicit operator check only. Normal boots do not use provider credits.
    // The per-topic lease and shared cache also cover simultaneous replica starts.
    const expires = Number(process.env.STUDIO_ARCHIVE_CHECK_UNTIL || 0);
    if (expires > Date.now() && expires - Date.now() <= 1200000 && state.connection.remainingCredits >= 20) {
      try {
        const result = await (await topicSearch(true)).json();
        if (result.ok && result.hits.length > 0) {
          const again = await (await topicSearch(true)).json();
          const archive = result.hits.some(h => new URL(h.url).hostname === 'pubs.usgs.gov');
          const cached = again.cached === true && JSON.stringify(again.hits) === JSON.stringify(result.hits);
          console.log('[studio-check] Alabama archive hits=' + result.hits.length + ' USGS=' + archive + ' cached=' + cached);
        } else console.log('[studio-check] Archive check returned no usable results');
      } catch { console.log('[studio-check] Archive search unavailable'); }
    }
    stage = 'YouTube import access';
    assert.equal((await read('/uploads', false)).status, 401);
    const guard = await fetch(origin + '/api/youtube/client', {
      method: 'POST', headers: { Origin: publicOrigin, 'Content-Type': 'application/json' },
      body: '{}', redirect: 'error', signal: AbortSignal.timeout(8000)
    });
    assert.equal(guard.status, 401);
    const uploads = await read('/uploads', true);
    assert.equal(uploads.status, 200);
    const html = await uploads.text();
    assert(html.includes('YouTube channel'));
    const pin = process.env.YOUTUBE_TARGET_CHANNEL_ID;
    if (pin) {
      assert(/^UC[\w-]{22}$/.test(pin));
      assert(html.includes('Locked upload destination'));
      assert(html.includes('https://www.youtube.com/channel/' + pin + '"'));
      assert(html.includes('https://studio.youtube.com/channel/' + pin + '/content'));
      assert(html.includes(process.env.YOUTUBE_TARGET_HANDLE || '@idiosynsatiable'));
      const saved = html.includes('Google authorization saved');
      const status = saved ? 'saved' : html.includes('Google authorization pending') ? 'pending' : 'unavailable';
      console.log('[studio-check] PASS pinned channel ' + pin + ' Google=' + status +
        ' manual=' + html.includes('Automatic publishing is off.'));
    }
    if (html.includes('Set up YouTube with Google Cloud')) {
      assert(html.includes(publicOrigin + '/api/youtube/callback'));
      console.log('[studio-check] PASS owner-only Google client import and Studio callback');
    } else {
      console.log('[studio-check] PASS owner-only YouTube page and client import access control');
    }
    stage = 'OpenAI setup isolation';
    assert.equal((await read('/connect/openai', false)).status, 200);
    const unpaired = await fetch(origin + '/api/openai/pair', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{Origin:publicOrigin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},
      body:JSON.stringify({action:'save',key:'denied'})
    });
    assert.equal(unpaired.status,403);
    console.log('[studio-check] PASS unpaired OpenAI save rejected');
    stage = 'phone setup isolation';
    const page = await read('/connect/firecrawl', false);
    assert.equal(page.status, 200);
    assert((await page.text()).includes('Connect Firecrawl'));
    const probe = async (input, headers = {}) => fetch(origin + link + '/handoff', {
      method: 'POST', redirect: 'error', headers: { Origin: publicOrigin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(input), signal: AbortSignal.timeout(8000)
    });
    const idle = await probe({action:'status'});
    assert.equal(idle.status, 200);
    assert.deepEqual(await idle.json(), {ok:true, state:'idle'});
    assert.equal((await probe({action:'approve'})).status, 400);
    assert.equal((await probe({action:'status'}, {Origin:'https://outside.example'})).status, 403);
    console.log('[studio-check] PASS receipt check and refusal of public approval');
    const denied = await fetch(origin + link + '/pair', {
      method: 'POST', redirect: 'manual', headers: { Origin: publicOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({device: randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')}),
      signal: AbortSignal.timeout(12000)
    });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error, 'approval_required');
    assert.equal((await read('/settings', false)).status, 401);
    assert.equal((await read(link + '/pair', false)).status, 401);
    if (process.env.FIRECRAWL_PAIR_APPROVAL && Number(process.env.FIRECRAWL_PAIR_APPROVAL.split(':')[1]) > Date.now()) console.log('[studio-check] Phone approval window configured');
    console.log('[studio-check] PASS phone setup page and unapproved device rejection');
    console.log('[studio-check] PASS Firecrawl owner gate, storage status, settings and authorization redirect');
  }
  // Check the server credential using read-only model discovery. Never run a
  // paid generation on startup or return provider payloads to application logs.
  if (process.env.OPENAI_API_KEY) {
    try {
      const check = await fetch('https://api.openai.com/v1/models', {
        redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY }
      });
      if (check.ok) {
        const catalog = await check.json();
        const available = new Set(catalog.data.map(item => item.id));
        console.log('[studio-check] OpenAI authenticated. Script model listed=' +
          available.has(process.env.OPENAI_AUTONOMY_MODEL || 'gpt-5.1') + ' voice model listed=' +
          available.has(process.env.OPENAI_TTS_MODEL || 'tts-1-hd'));
      } else {
        console.log('[studio-check] OpenAI model list HTTP ' + check.status);
      }
    } catch { console.log('[studio-check] OpenAI model availability unknown'); }
  }
  let previous = await readFile(receipt, 'utf8').then(JSON.parse).catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  const restored = !!previous?.sha256;
  if (!previous) {
    stage = 'enqueue';
    const job = {
      userId: 'studio-verification', projectId: randomUUID(), title: 'Faceless Studio sound check',
      script: 'This is the Faceless Studio sound check. The picture and the voice travel through the same background queue. When the render finishes, the studio checks the downloaded video.',
      storyboardScenes: 2, shortsCount: 0
    };
    const response = await local('/api/render/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job) });
    assert.equal(response.status, 202);
    previous = { jobId: (await response.json()).job.id };
    await save(previous);
  }
  stage = 'render result';
  assert.match(previous.jobId, /^[a-f0-9-]{36}$/);
  const outputs = await waitFor(async () => {
    const res = await local('/api/render/jobs/' + previous.jobId);
    assert.equal(res.status, 200);
    const state = await res.json();
    if (['running','queued'].includes(state.status)) return;
    assert.equal(state.status, 'completed');
    return state.outcome.outputs;
  }, 240000);
  stage = 'download';
  const url = outputs.find(o => o.profile === 'YouTube long-form 16:9')?.downloadUrl;
  assert(url?.startsWith('/api/render/files?'));
  assert.equal((await local(url, {}, false)).status, 401);
  const response = await local(url);
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (restored) assert.equal(sha256, previous.sha256);
  stage = 'codecs';
  const ffprobe = process.env.FFPROBE_BINARY || '/usr/bin/ffprobe';
  const scratch = await mkdtemp(path.join(tmpdir(), 'studio-check-'));
  try {
    // MP4 probing must be seekable. ffprobe can close a pipe early on a fast-start MP4.
    const localFile = path.join(scratch, 'verification.mp4');
    await writeFile(localFile, bytes, {flag:'wx', mode:0o600});
    const streams = JSON.parse(execFileSync(ffprobe, ['-v','error','-show_entries','stream=codec_name,width,height','-of','json',localFile], {encoding:'utf8'})).streams;
    stage = 'video profile';
    assert(streams.some(s => s.codec_name === 'h264' && s.width === 1920 && s.height === 1080));
    stage = 'audio profile';
    assert(streams.some(s => s.codec_name === 'aac'));
  } finally {
    await rm(scratch, {recursive:true,force:true});
  }
  await save({ jobId: previous.jobId, sha256 });
  console.log('[studio-check] PASS 1080p H264/AAC, owner gate, background worker and download. ' +
    (restored ? 'Redis and persisted media matched.' : 'Volume receipt saved.') + ' sha256=' + sha256);
} catch {
  console.error('[studio-check] FAIL at ' + stage);
  process.exitCode = 1;
}
