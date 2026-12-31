import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { sha, rejectLegacy } from '../src/fnj/standard11.mjs';
import { classify, matchSegment, checkWindow } from '../src/fnj/proof.mjs';
import { initialize, pinSourceVoice, pinVoice, status, update } from '../src/fnj/coordinator.mjs';

// Tiny deterministic synthetic signals. No production materials or approvals.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fnj-proof-'));
after(() => fs.rmSync(home, { recursive: true, force: true }));
const root = path.join(home, 'private');
process.env.FNJ_STATE_ROOT = root;
const at = name => path.join(home, name);
const ff = (...args) => execFileSync('/usr/bin/ffmpeg', ['-v', 'error', '-nostdin', '-threads', '1', ...args]);
ff('-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=11:duration=0.82', '-threads', '1', at('art-%d.png'));
ff('-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30:duration=1',
  '-f', 'lavfi', '-i', 'sine=frequency=411:sample_rate=44100:duration=1', '-c:v', 'libx264',
  '-threads', '1', '-preset', 'ultrafast', '-ac','2','-c:a','aac',at('episode.mp4'));
ff('-i',at('episode.mp4'),'-map','0:a:0','-af','aresample=48000,atrim=start_sample=0:end_sample=48000','-ac','2','-ar','48000','-c:a','pcm_s16le',at('411.wav'));
// Real AAC 44.1 -> PCM 48 -> AAC 48. Include a local gain change and a phase inversion.
for (const [name, filter] of [['60','anull'], ['gain','volume=0.4:enable=between(t\\,0.4\\,0.6)'],
  ['invert','pan=stereo|c0=c0|c1=-1*c1']]) {
  ff('-f','lavfi','-i','testsrc2=size=160x90:rate=60:duration=1','-i',at('411.wav'),
    '-c:v','libx264','-threads','1','-preset','ultrafast','-af',filter,'-ac','2',
    '-c:a','aac','-b:a','288k',at(name + '.mp4'));
}
ff('-i',at('episode.mp4'),'-i',at('411.wav'),'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac',at('30.mp4'));
ff('-f', 'lavfi', '-i', 'sine=frequency=452:sample_rate=48000:duration=1', '-ac', '2', at('452.wav'));
const asset = (id, file, role, status = 'approved', metadata = {}) =>
  ({ id, file, role, status, version: 'fixture', sha256: sha(at(file)), ...metadata });
const film = asset('source', 'episode.mp4', 'episode-source');
const clip = asset('clip', '411.wav', 'voice-candidate', 'candidate', {
  source: 'source', speaker: 'A', startMs: 0, endMs: 1000, text: 'Fixture'
});
const spec = { standard: 11, userId: 'operator', projectId: 'private01', youtubeId: '00000000000',
  coordinator: 'lead', assets: [
    ...['scale-guide','flap-guide','jack-guide','color-guide','angles-guide'].map((g,i) => asset(g,'art-' + (i+1) + '.png',g)),
    asset('art','art-6.png','sequence-sheet'), asset('extra','art-7.png','sequence-sheet','candidate'),
    asset('retired','art-8.png','sequence-sheet','rejected'), film, clip,
    asset('temp','452.wav','guide-take','candidate',{speaker:'A'})
  ] };
const params = [root, spec.userId, spec.projectId];
const init = initialize(root, spec, home);
const perform = (op, body) => update(...params, op, body, home);
const claim = unit => perform('claim', { unit, base: 0, owner: 'animator' });
const proof = (unit, fps = 60) => ({
  unit, owner: 'animator', base: 1, revision: 'v1', kind: 'action', fps: fps + '/1',
  media: fps + '.mp4', mediaHash: sha(at(fps + '.mp4')), cues: [],
  frames: Array.from({ length: fps }, (_, frame) => ({ frame, type: 'action', asset: 'art', pose: 'p' + Math.floor(frame/5) }))
});
const spoken = unit => {
  const p = proof(unit);
  p.kind = 'dialogue';
  p.cues = [{id:'cue',speaker:'A',text:'Fixture',start:0,end:60,visibility:'visible',take:'clip'}];
  p.frames.forEach(f => Object.assign(f, {type:'dialogue',speaker:'A',mouth:f.frame < 20 ? 'rest' : 'open'}));
  return p;
};
function target(s, n = -1) {
  const row = s.proofs.at(n);
  return { unit:s.unit, base:s.generation, revision:row.revision, manifestHash:row.manifestHash, mediaHash:row.mediaHash };
}
function review(s) {
  const row = s.proofs.at(-1);
  const checks = Object.fromEntries(['likeness','motion','continuity','playback','audibleVoice','integratedMouth','lipSync']
    .map(check => [check,{status:'pass',evidence:'synthetic ' + check}]));
  return { ...target(s), reviewer:'reviewer', ranges:[{ start:0, end:row.media.frameCount, checks }] };
}
const approve = s => perform('approve', { ...target(s), actor:'lead', creator:'creator', creatorApproved:true,
  evidence:'synthetic test', reviewHash:s.proofs.at(-1).reviewHash });

test('registration blocks generic assembly, persistent write-once source lock', () => {
  assert.throws(() => rejectLegacy({ userId: spec.userId, projectId: spec.projectId }), /STANDARD_11/);
  assert.throws(() => initialize(root, spec, home), /already pinned/);
  assert.equal(status(...params).sourceHash, init.sourceHash);
});
test('required guides, roles, unique bytes and exact pins cannot fall back', () => {
  const fail = (change, re) => {
    const s = structuredClone(spec); s.projectId = 'bad'; change(s.assets);
    assert.throws(() => initialize(root, s, home), re);
  };
  fail(a => { a[0].status = 'candidate'; }, /scale-guide/);
  fail(a => { a[0].sha256 = '0'.repeat(64); }, /hash mismatch/);
  fail(a => { a[5].role = 'automatic'; }, /role/);
  fail(a => { a[5].sha256 = a[0].sha256; }, /alias/);
  fail(a => { a[5].file = '../escape'; }, /unsafe/);
  fail(a => { a[5].sequence = 'I03'; }, /Retired/);
  fail(a => { a[9].source = 'art'; }, /episode/);
  fail(a => { a[9].status = 'approved'; }, /candidate/);
});
test('exclusive owner and generation persist across concurrent CLI processes', async () => {
  const run = owner => promisify(execFile)(process.execPath, ['scripts/fnj-coordinator.mjs', 'claim',
    spec.userId, spec.projectId, 'race', owner, '0']);
  const race = await Promise.allSettled([run('one'), run('two')]);
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
  const state = status(...params, 'race');
  assert.equal(state.generation, 1);
  assert.throws(() => claim('race'), /Stale/);
  assert.throws(() => perform('claim',{unit:'race',owner:'other',base:1}), /claimed/);
  assert.throws(() => perform('submit',proof('race')), /owner/);
  assert.throws(() => perform('handoff',{unit:'race',owner:'other',base:1,actor:'stranger',reason:'test'}), /Coordinator/);
  perform('handoff',{unit:'race',base:1,actor:'lead',owner:'other',reason:'shift'});
  assert.equal(status(...params,'race').owner,'other');
  assert.throws(() => perform('submit',proof('race')), /Stale/);
});
test('bridge regression counts exactly 88 action frames and no dialogue', () => {
  const p = proof('bridge');
  p.frames.push(...p.frames.slice(0,28).map((f,i) => ({...f, frame:60+i})));
  p.fps = '60/1';
  assert.deepEqual(classify(p).counts, { action:88, dialogue:0, reaction:0 });
  p.frames[54].type = 'dialogue';
  assert.throws(() => classify(p), /outside visible/);
});
test('visible speech requires correct speaker, per-frame mouth and changing poses', () => {
  const p = spoken('mouth');
  for (const field of ['speaker', 'type', 'mouth']) {
    const x = structuredClone(p); delete x.frames[9][field];
    assert.throws(() => classify(x), /mouth at 9/);
  }
  p.frames.forEach(f => { f.mouth = 'rest'; });
  assert.throws(() => classify(p), /Static/);
  p.cues[0].visibility = 'offscreen';
  p.frames = proof('offs').frames;
  assert.equal(classify(p).counts.dialogue, 0);
});
test('real 60 fps decode, hash, frame count and strict role gates', () => {
  claim('decode');
  const p = proof('decode');
  assert.throws(() => perform('submit', { ...p, mediaHash:'f'.repeat(64) }), /hash mismatch/);
  assert.throws(() => perform('submit', { ...p, fps:'30/1' }), /declared FPS/);
  assert.throws(() => perform('submit', { ...p, frames:p.frames.slice(0,59) }), /frame count/);
  for (const key of ['clip','retired','missing']) {
    const wrong = structuredClone(p); wrong.frames[0].asset = key;
    assert.throws(() => perform('submit',wrong), /source role/);
  }
  const s = perform('submit',p);
  assert.equal(s.proofs[0].media.frameCount,60);
  assert.deepEqual(s.proofs[0].blockers,['independent-review','creator-approval']);
  assert.equal(s.selected,null);
  assert.equal(s.releaseAllowed,false);
  assert.throws(() => perform('submit',p), /Stale/);
  assert.throws(() => perform('submit',{ ...p, base:2 }), /already used/);
});
test('candidate art is private-only, rejection is bound to frame range, no relabel', () => {
  claim('temporary');
  const p = proof('temporary'); p.frames[0].asset = 'extra';
  const s = perform('submit', p);
  assert.throws(() => perform('review',review(s)), /candidate-art/);
  const event = { ...target(s), actor:'lead', start:0, end:61, reason:'synthetic defect' };
  assert.throws(() => perform('reject',event), /interval/);
  perform('reject',{ ...event, end:1 });
  assert.throws(() => perform('submit',{...p,base:3,revision:'v2'}), /relabeled/);
  assert.throws(() => perform('review',{...review(s),base:3}), /rejected/);
});
test('wrong performance bytes and even a millisecond of missing source audio fail binding', () => {
  assert.throws(() => matchSegment(at('episode.mp4'),at('452.wav'),{startMs:0,endMs:1000}), /PCM does not match/);
  assert.throws(() => matchSegment(at('episode.mp4'),at('411.wav'),{startMs:1,endMs:1000}), /exact-length/);
  assert.throws(() => matchSegment(at('episode.mp4'),at('411.wav'),{startMs:2000,endMs:3000}), /interval unavailable/);
});
test('no missing, wrong speaker or invented text can bypass cue review', () => {
  claim('voices');
  const p = spoken('voices');
  const wrong = structuredClone(p);
  wrong.cues[0].speaker = 'B';
  for (const f of wrong.frames) f.speaker = 'B';
  assert.throws(() => perform('submit', wrong), /Wrong speaker/);
  p.cues[0].text = 'invented';
  assert.throws(() => perform('submit',p), /line mismatch/);
  p.cues[0].take = null;
  assert.match(perform('submit',p).proofs[0].blockers.join(' '), /missing-take/);
});
test('original audio requires exact independent listening evidence, provisional guide stays blocked', () => {
  claim('speech');
  const p = spoken('speech');
  p.sourceWindow = { asset:'source',startMs:0,endMs:1000 };
  const s = perform('submit',p);
  assert.throws(() => perform('review',review(s)), /unverified-reference/);
  const receipt = { asset:'clip', speaker:'A', sha256:clip.sha256, episodeHash:film.sha256, sourceHash:init.sourceHash,
    youtubeId:spec.youtubeId, startMs:0, endMs:1000, creatorApproved:true, creator:'creator', reviewer:'listener',
    listeningEvidence:'synthetic test', provenanceEvidence:'synthetic test', approvalEvidence:'synthetic test' };
  receipt.text = 'Fixture';
  assert.throws(() => pinVoice(...params,receipt), /bind/);
  assert.throws(() => pinSourceVoice(...params,{ ...receipt,text:'unrelated' }), /source clip/);
  const binding = pinSourceVoice(...params,receipt);
  assert.equal(binding.listeningApproved,false);
  assert.equal(binding.status,'listening-approval-open');
  assert.equal(binding.samplesPerChannel,48000);
  assert.equal(status(...params).voices[0].referenceHash,null);
  assert.throws(() => perform('review',review(s)), /listening-approval-open/);
  assert.throws(() => pinVoice(...params,{ ...receipt, startMs:1 }), /source clip/);
  assert.throws(() => pinVoice(...params,{ ...receipt, reviewer:'lead' }), /listening evidence/);
  pinVoice(...params, receipt);
  assert.throws(() => pinVoice(...params, receipt), /EEXIST/);
  const r = review(s);
  for (const key of ['audibleVoice','integratedMouth','lipSync']) {
    const bad = structuredClone(r);
    bad.ranges[0].checks[key].status = 'na';
    assert.throws(() => perform('review',bad), /Open review/);
  }
  const accepted = perform('review',r);
  assert.equal(accepted.proofs[0].status,'reviewed');
  const guide = spoken('guide'); claim('guide'); guide.cues[0].take = 'temp';
  assert.match(perform('submit',guide).proofs[0].blockers.join(' '), /provisional/);
});
test('exact episode claims require comparison even after listening approval', () => {
  claim('no-window');
  const s = perform('submit',spoken('no-window'));
  assert.match(s.proofs[0].blockers.join(' '), /source-window-comparison-open/);
  assert.throws(() => perform('review',review(s)), /source-window-comparison-open/);
});
test('misplaced, overlapping, short or out-of-window cues cannot claim a source take', () => {
  const p = spoken('coverage');
  p.sourceWindow = { asset:'source',startMs:0,endMs:1000 };
  const check = x => checkWindow(x,[clip]);
  assert.throws(() => check({...p,sourceWindow:{ ...p.sourceWindow,endMs:990 }}), /picture duration/);
  assert.throws(() => check({...p,sourceWindow:{ ...p.sourceWindow,asset:'elsewhere' }}), /Wrong source/);
  assert.throws(() => check({...p,cues:[{ ...p.cues[0],end:20 }]}), /Insufficient/);
  assert.throws(() => checkWindow(p,[{ ...clip, startMs:120 }]), /misplaced/);
  assert.throws(() => check({...p,cues:[p.cues[0],p.cues[0]]}), /Overlapping/);
});
test('both channels and local gain matter, split visibility and trimmed pauses can pass', () => {
  claim('window');
  const p = spoken('window');
  p.sourceWindow = { asset:'source',startMs:0,endMs:1000 };
  p.cues[0].end = 32;
  p.cues.push({ ...p.cues[0], id:'tail', start:32, end:52, visibility:'offscreen' });
  for(let i=32;i<60;i++) p.frames[i] = { frame:i, type:'reaction',asset:'art',pose:'look' };
  for (const media of ['gain.mp4','invert.mp4']) {
    assert.throws(() => perform('submit',{ ...p,media,mediaHash:sha(at(media)) }), /Episode audio mismatch/);
  }
  const s = perform('submit',p);
  const match = s.proofs[0].media.audioComparison;
  assert.equal(match.windows,5);
  assert.equal(match.samplesPerChannel,48000);
  assert.equal(match.coverage[0].portions,2);
  assert.ok(match.minCorrelation >= 0.95 && match.maxEnergyDriftDb <= 1.5);
});
test('review covers every frame, exact creator sign-off, private rollback only', () => {
  claim('cuts');
  const s = perform('submit',proof('cuts'));
  const r = review(s);
  const short = structuredClone(r); short.ranges[0].end--;
  assert.throws(() => perform('review',short), /Incomplete/);
  assert.throws(() => perform('review',{...r,reviewer:'animator'}), /Independent/);
  assert.throws(() => perform('review',{...r,mediaHash:'0'.repeat(64)}), /stale/);
  const missing = structuredClone(r); delete missing.ranges[0].checks.likeness;
  assert.throws(() => perform('review',missing), /likeness/);
  assert.throws(() => approve(s), /creator/);
  const first = approve(perform('review',r));
  assert.equal(first.selected,'v1');
  const second = perform('submit',{...proof('cuts',30),revision:'v2',base:first.generation});
  assert.equal(second.selected,'v1');
  const approved = approve(perform('review',review(second)));
  assert.equal(approved.selected,'v2');
  const restored = perform('rollback',{...target(approved,0),actor:'lead',reason:'synthetic'});
  assert.equal(restored.selected,'v1');
  assert.equal(restored.releaseAllowed,false);
  assert.equal(status(...params,'cuts').proofs.length,2);
});
test('changed archived media fails status, never silently replaced', () => {
  const file = path.join(...params,'coordinator','objects',sha(at('60.mp4')));
  fs.chmodSync(file,0o600);
  fs.writeFileSync(file,'mutated');
  assert.throws(() => status(...params,'decode'), /Pinned bytes/);
});

test('whole-cell check flags the wrong drawing, a flipped image and an invalid index', async () => {
  const { compareCell } = await import('../src/fnj/panels.mjs');
  const a = Buffer.alloc(96 * 54 * 3), flip = Buffer.alloc(a.length);
  const b = Buffer.alloc(a.length, 87);
  for (let offset = 0; offset < a.length; offset += 96 * 3) {
    a.fill(240, offset, offset + 48 * 3);
    flip.fill(240, offset + 48 * 3, offset + 96 * 3);
  }
  assert.deepEqual(compareCell(a, [a, b], 1).flags, []);
  assert.ok(compareCell(flip, [a, b], 1).flags.includes('check-mirror'));
  assert.ok(compareCell(b, [a, b], 1).flags.includes('check-panel'));
  assert.throws(() => compareCell(b, [a, b], 0), /panel/);
});
