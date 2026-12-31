// Trusted, private operator only. Actor names record attestations, not authentication.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerProject, STANDARD, RETIRED, canonicalDigest, relativeFile, pngDrawing, sha } from './standard11.mjs';
import { requireThat as must, hash, id, text, range, classify, checkRecording, checkMedia, checkReview, matchSegment, checkWindow, compareWindow } from './proof.mjs';

const guides = ['scale-guide', 'flap-guide', 'jack-guide', 'color-guide', 'angles-guide'];
const art = ['sequence-sheet', 'model-sheet'];
const audio = ['voice-candidate', 'voice-reference', 'guide-take', 'performance'];
const roles = [...guides, ...art, ...audio, 'episode-source', 'sequence-index', 'script', 'directive', 'other'];
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const now = () => new Date().toISOString();

// Publish an already complete file with link(2), never replace the destination.
// Two processes racing for the same next generation cannot both commit.
function publish(dest, fill) {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, '.' + randomUUID());
  try {
    fill(tmp);
    fs.chmodSync(tmp, 0o400);
    const fd = fs.openSync(tmp, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.linkSync(tmp, dest);
  } finally { fs.rmSync(tmp, { force: true }); }
}
const write = (file, row) => publish(file, tmp =>
  fs.writeFileSync(tmp, JSON.stringify(row, null, 2) + '\n', { flag: 'wx', mode: 0o600 }));

function object(dir, digest, source) {
  must(hash(digest), 'SHA-256 required');
  const file = path.join(dir, 'objects', digest);
  if (source) {
    must(sha(source) === digest, 'Source hash mismatch');
    if (!fs.existsSync(file)) {
      try {
        publish(file, tmp => {
          fs.copyFileSync(source, tmp, fs.constants.COPYFILE_EXCL);
          must(sha(tmp) === digest, 'Source changed while saving');
        });
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
  }
  must(fs.lstatSync(file).isFile() && sha(file) === digest, 'Pinned bytes changed');
  return file;
}

function validateAsset(a, assets) {
  must(id(a.id) && hash(a.sha256) && roles.includes(a.role) && text(a.version) &&
    ['approved', 'candidate', 'rejected'].includes(a.status), 'Missing source identity, status, role, hash or version');
  if (a.status === 'rejected') return;
  if (audio.includes(a.role)) must(id(a.speaker), 'Speaker required');
  if (['voice-candidate', 'guide-take'].includes(a.role)) must(a.status === 'candidate', 'Provisional audio must stay candidate');
  if (['voice-reference', 'voice-candidate'].includes(a.role)) {
    const source = assets.find(s => s.id === a.source);
    must(source?.role === 'episode-source' && source.status === 'approved' &&
      Number.isSafeInteger(a.startMs) && a.startMs >= 0 && Number.isSafeInteger(a.endMs) && a.endMs > a.startMs,
    'Original episode and source interval required');
  }
  if (a.role === 'performance') {
    must(a.route === 'original-approved-local' && a.speed === 1 && hash(a.referenceHash) &&
      text(a.text), 'Original take lineage required');
  }
  must(!RETIRED.includes(a.sequence) || a.status !== 'approved', 'Retired reference cannot be approved');
}

export function initialize(root, spec, baseDir) {
  must(spec.standard === STANDARD && id(spec.coordinator) && Array.isArray(spec.assets) &&
    typeof spec.youtubeId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(spec.youtubeId), 'Invalid coordinator spec');
  const dir = path.join(registerProject(root, spec.userId, spec.projectId), 'coordinator');
  const lock = path.join(dir, 'sources.json');
  must(!fs.existsSync(lock), 'Sources are already pinned');
  const assets = spec.assets;
  must(new Set(assets.map(a => a.id)).size === assets.length &&
    new Set(assets.map(a => a.sha256)).size === assets.length, 'Duplicate source ID or byte alias');
  for (const g of guides) must(assets.filter(a => a.role === g && a.status === 'approved').length === 1,
    'Exactly one approved ' + g + ' required');
  must(assets.filter(a => a.role === 'episode-source' && a.status === 'approved').length <= 1,
    'Ambiguous episode source');
  for (const a of assets) {
    validateAsset(a, assets);
    const file = object(dir, a.sha256, relativeFile(baseDir, a.file));
    if (a.status === 'rejected') continue;
    if (guides.includes(a.role) || art.includes(a.role)) pngDrawing(file);
    if (audio.includes(a.role)) checkRecording(file);
  }
  const sourceHash = canonicalDigest(spec);
  write(lock, { spec, sourceHash, savedAt: now() });
  return { sourceHash, assets: assets.length, releaseAllowed: false };
}

function context(root, user, project) {
  must(id(user) && id(project), 'Invalid project identity');
  const dir = path.join(root, user, project, 'coordinator');
  const { spec, sourceHash } = read(path.join(dir, 'sources.json'));
  must(spec.userId === user && spec.projectId === project && canonicalDigest(spec) === sourceHash, 'Source register changed');
  // The same episode may supply many lines. Check each immutable object once
  // per command, including when several cues share a source.
  const verified = new Set();
  function requireSource(key, allowed, provisional = false) {
    const a = spec.assets.find(x => x.id === key);
    must(a && allowed.includes(a.role) && (a.status === 'approved' || (provisional && a.status === 'candidate')),
      'Missing, rejected or wrong source role for ' + key);
    if (!verified.has(a.sha256)) {
      object(dir, a.sha256);
      verified.add(a.sha256);
    }
    return a;
  }
  return { dir, spec, sourceHash, requireSource };
}

function bindingFile(ctx, key) {
  must(id(key), 'Clip ID required');
  return path.join(ctx.dir, 'bound', key + '.json');
}

function verifySegmentIdentity(ctx, receipt) {
  const clip = ctx.requireSource(receipt.asset, ['voice-candidate', 'voice-reference'], true);
  const original = ctx.requireSource(clip.source, ['episode-source']);
  must(receipt.speaker === clip.speaker && receipt.sha256 === clip.sha256 &&
    receipt.episodeHash === original.sha256 && receipt.sourceHash === ctx.sourceHash &&
    receipt.youtubeId === ctx.spec.youtubeId && receipt.startMs === clip.startMs &&
    receipt.endMs === clip.endMs && text(clip.text) && receipt.text === clip.text,
  'Receipt does not match source clip');
  must(id(receipt.reviewer) && text(receipt.provenanceEvidence), 'Provenance and reviewer required');
  return { clip, original };
}

function bound(ctx, key) {
  const file = bindingFile(ctx, key);
  if (!fs.existsSync(file)) return null;
  const evidence = read(file);
  const { clip } = verifySegmentIdentity(ctx, evidence);
  must(clip.id === key && hash(evidence.pcmHash) && evidence.samplesPerChannel === (clip.endMs - clip.startMs) * 48,
    'Invalid reference pin');
  return evidence;
}

export function pinSourceVoice(root, user, project, receipt) {
  const ctx = context(root, user, project);
  const { clip, original } = verifySegmentIdentity(ctx, receipt);
  const pcm = matchSegment(object(ctx.dir, original.sha256), object(ctx.dir, clip.sha256), clip);
  const evidence = {
    asset: clip.id, speaker: clip.speaker, sha256: clip.sha256, episodeHash: original.sha256,
    sourceHash: ctx.sourceHash, youtubeId: ctx.spec.youtubeId, text: clip.text, startMs: clip.startMs,
    endMs: clip.endMs, reviewer: receipt.reviewer, provenanceEvidence: receipt.provenanceEvidence,
    ...pcm, boundAt: now(), sourcePinned: true, listeningApproved: false, status: 'listening-approval-open', releaseAllowed: false
  };
  write(bindingFile(ctx, clip.id), evidence);
  return evidence;
}

function voicePath(ctx, key) {
  must(id(key), 'Voice asset required');
  return path.join(ctx.dir, 'voices', key + '.json');
}

function listeningEvidence(ctx, receipt) {
  const { clip } = verifySegmentIdentity(ctx, receipt);
  must(bound(ctx, clip.id), 'Source-only bind required before listening approval');
  must(receipt.creatorApproved === true && id(receipt.creator) && id(receipt.reviewer) &&
    ![receipt.creator, ctx.spec.coordinator].includes(receipt.reviewer) && text(receipt.listeningEvidence) &&
    text(receipt.approvalEvidence), 'Creator and independent listening evidence required');
  return clip;
}

function references(ctx, speaker) {
  return ctx.spec.assets.filter(a => a.speaker === speaker && ['voice-candidate','voice-reference'].includes(a.role) &&
    fs.existsSync(voicePath(ctx, a.id))).map(a => {
      const clip = listeningEvidence(ctx, read(voicePath(ctx, a.id)));
      must(clip.id === a.id, 'Stale voice approval');
      return clip;
    });
}

export function pinVoice(root, user, project, receipt) {
  const ctx = context(root, user, project);
  const clip = listeningEvidence(ctx, receipt);
  write(voicePath(ctx, clip.id), { ...receipt, savedAt: now() });
  return { speaker: clip.speaker, referenceHash: clip.sha256, releaseAllowed: false };
}

function inspect(ctx, p, mediaFile) {
  must(!p.paidApis && !p.burnedCaptions && !p.interpolated && !p.releaseAllowed,
    'Private proof disallows paid generation, interpolation, burned captions or release');
  const { counts, sources } = classify(p);
  const blockers = new Set(), originals = new Map();
  for (const a of ctx.spec.assets) if (guides.includes(a.role) && a.status === 'approved') object(ctx.dir, a.sha256);
  for (const key of sources) {
    const a = ctx.requireSource(key, art, true);
    if (a.status !== 'approved') blockers.add('candidate-art:' + key);
    if (RETIRED.includes(a.sequence)) blockers.add('retired:' + a.sequence);
  }
  const media = checkMedia(mediaFile, p.fps, p.frames.length);
  if (p.cues.length && !media.hasAudio) blockers.add('missing-mix');
  for (const c of p.cues) {
    const clips = references(ctx, c.speaker);
    if (c.take === null) { blockers.add('missing-take:' + c.id); continue; }
    const take = ctx.requireSource(c.take, audio, true);
    must(take.speaker === c.speaker, 'Wrong speaker at ' + c.id);
    if (take.role === 'performance') {
      must(take.text === c.text, 'Wrong performance line');
      if (!clips.some(a => a.sha256 === take.referenceHash)) blockers.add('unverified-performance-reference:' + c.id);
      if (take.status !== 'approved') blockers.add('candidate-take:' + c.id);
    } else if (take.role === 'guide-take') {
      blockers.add('provisional-take:' + c.id);
    } else {
      must(take.text === c.text, 'Original line mismatch at ' + c.id);
      originals.set(take.id, take);
      if (!bound(ctx, take.id)) blockers.add('unverified-reference:' + c.id);
      else if (!clips.some(a => a.id === take.id)) blockers.add('listening-approval-open:' + c.id);
    }
  }
  if (originals.size) {
    if (!p.sourceWindow) blockers.add('source-window-comparison-open');
    else {
      const coverage = checkWindow(p, originals.values());
      const source = ctx.requireSource(p.sourceWindow.asset, ['episode-source']);
      must(media.channels === 2, 'Episode comparison requires stereo proof audio');
      media.audioComparison = {
        ...compareWindow(object(ctx.dir, source.sha256), mediaFile, p.sourceWindow),
        episodeHash: source.sha256, coverage
      };
    }
  }
  must(sha(mediaFile) === p.mediaHash, 'Media changed during validation');
  return { media, counts, blockers: [...blockers] };
}

const eventName = generation => String(generation).padStart(12, '0') + '.json';
function history(ctx, unit) {
  must(id(unit), 'Invalid unit');
  const dir = path.join(ctx.dir, 'units', unit);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => !f.startsWith('.')).sort() : [];
  let state = { unit, generation: 0, owner: null, selected: null, proofs: [] };
  for (const file of files) {
    const row = read(path.join(dir, file));
    must(file === eventName(state.generation + 1) && row.generation === state.generation + 1 &&
      row.unit === unit && row.sourceHash === ctx.sourceHash && row.previous === canonicalDigest(state),
    'Damaged or incomplete unit history');
    state = row;
  }
  return { state, dir };
}

function recheck(ctx, row) {
  const proof = read(object(ctx.dir, row.manifestHash));
  must(proof.revision === row.revision && proof.mediaHash === row.mediaHash, 'Wrong proof version');
  const report = inspect(ctx, proof, object(ctx.dir, row.mediaHash));
  if (row.reviewHash) checkReview(proof, read(object(ctx.dir, row.reviewHash)), ctx.spec.coordinator);
  if (row.approvalHash) object(ctx.dir, row.approvalHash);
  if (row.rejectionHash) object(ctx.dir, row.rejectionHash);
  return { proof, report };
}

export function status(root, user, project, unit) {
  const ctx = context(root, user, project);
  if (!unit) {
    for (const a of ctx.spec.assets) object(ctx.dir, a.sha256);
    const voices = [...new Set(ctx.spec.assets.filter(a => audio.includes(a.role)).map(a => a.speaker).filter(Boolean))];
    const boundSegments = ctx.spec.assets.filter(a => ['voice-candidate', 'voice-reference'].includes(a.role))
      .map(a => bound(ctx, a.id)).filter(Boolean).map(b => ({
        asset: b.asset, speaker: b.speaker, pcmHash: b.pcmHash, sourcePinned: true,
        status: fs.existsSync(voicePath(ctx, b.asset)) ? 'listening-approved' : 'listening-approval-open'
      }));
    return { sourceHash: ctx.sourceHash, assets: ctx.spec.assets.length, boundSegments,
      voices: voices.map(speaker => {
        const verified = references(ctx, speaker).map(a => a.sha256);
        return { speaker, referenceHash: verified.length === 1 ? verified[0] : null, verified };
      }),
      releaseAllowed: false };
  }
  const { state } = history(ctx, unit);
  for (const row of state.proofs) {
    const { report } = recheck(ctx, row);
    row.currentBlockers = blockers(row, report);
    must(state.selected !== row.revision || (row.status === 'approved-private' && !row.currentBlockers.length),
      'Selected cut no longer meets review conditions');
  }
  return { ...state, releaseAllowed: false };
}

function blockers(row, report) {
  if (row.status === 'rejected') return ['rejected'];
  const reasons = [...report.blockers];
  if (!row.reviewHash) reasons.push('independent-review');
  if (!row.approvalHash) reasons.push('creator-approval');
  return reasons;
}

export function update(root, user, project, operation, request, baseDir) {
  const ctx = context(root, user, project);
  const { state, dir } = history(ctx, request.unit);
  const previous = canonicalDigest(state);
  must(request.base === state.generation, 'Stale unit generation. Read status before retrying');
  const coordinator = ctx.spec.coordinator;
  const actor = ['claim', 'submit'].includes(operation) ? request.owner :
    operation === 'review' ? request.reviewer : request.actor;
  must(id(actor), 'Actor required');
  if (operation === 'claim') {
    must(state.owner === null, 'Unit already claimed');
    state.owner = actor;
  } else if (operation === 'handoff') {
    must(actor === coordinator && id(request.owner) && text(request.reason), 'Coordinator handoff and reason required');
    state.owner = request.owner;
  } else if (operation === 'submit') {
    must(state.owner === actor, 'Only current owner may submit');
    must(id(request.revision) && !state.proofs.some(r => r.revision === request.revision), 'Revision already used or invalid');
    must(!state.proofs.some(r => r.status === 'rejected' && r.mediaHash === request.mediaHash), 'Rejected footage cannot be relabeled');
    const media = object(ctx.dir, request.mediaHash, relativeFile(baseDir, request.media));
    const report = inspect(ctx, request, media);
    const manifestHash = storeRecord(ctx, request);
    const row = { revision: request.revision, owner: actor, mediaHash: request.mediaHash,
      manifestHash, status: 'candidate', ...report };
    state.proofs.push(row);
  } else {
    const row = state.proofs.find(r => r.revision === request.revision);
    must(row && row.status !== 'rejected' && row.manifestHash === request.manifestHash &&
      row.mediaHash === request.mediaHash, 'Unknown, rejected or stale revision');
    const { proof, report } = recheck(ctx, row);
    Object.assign(row, report);
    if (operation === 'reject') {
      must(actor === coordinator && range(request, proof.frames.length) && text(request.reason), 'Coordinator, defect interval and reason required');
      row.status = 'rejected';
      row.rejectionHash = storeRecord(ctx, request);
      if (state.selected === row.revision) state.selected = null;
    } else if (operation === 'review') {
      must(!row.reviewHash && !report.blockers.length, 'Review blocked: ' + report.blockers.join(', '));
      checkReview(proof, request, coordinator);
      row.reviewHash = storeRecord(ctx, request);
      row.status = 'reviewed';
    } else if (operation === 'approve') {
      must(actor === coordinator && row.status === 'reviewed' && request.reviewHash === row.reviewHash &&
        id(request.creator) && request.creatorApproved === true && text(request.evidence) && !report.blockers.length,
      'Exact reviewed cut and creator evidence required');
      row.approvalHash = storeRecord(ctx, request);
      row.status = 'approved-private';
      state.selected = row.revision;
    } else if (operation === 'rollback') {
      must(actor === coordinator && row.status === 'approved-private' && !blockers(row, report).length &&
        state.selected !== row.revision && text(request.reason), 'Rollback requires a previously approved private cut');
      state.selected = row.revision;
    } else throw new Error('Unknown operation');
  }
  const event = { ...state, generation: state.generation + 1, sourceHash: ctx.sourceHash,
    previous, operation, actor, revision: request.revision ?? null, reason: request.reason ?? null,
    savedAt: now(), releaseAllowed: false };
  try { write(path.join(dir, eventName(event.generation)), event); }
  catch (e) {
    if (e.code === 'EEXIST') throw new Error('Concurrent write. Read status before retrying');
    throw e;
  }
  const result = structuredClone(event);
  for (const row of result.proofs) row.blockers = blockers(row, row);
  return result;
}

function storeRecord(ctx, value) {
  const key = canonicalDigest(value);
  const file = path.join(ctx.dir, 'objects', key);
  try { publish(file, tmp => fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  object(ctx.dir, key);
  return key;
}

// Only read the immutable stored proof and the sheets committed to this project.
export async function panels(root, user, project, request) {
  const { auditPanels } = await import('./panels.mjs');
  const ctx = context(root, user, project);
  const { state } = history(ctx, request.unit);
  const row = state.proofs.find(r => r.revision === request.revision);
  must(row && row.mediaHash === request.mediaHash && row.manifestHash === request.manifestHash,
    'Supply the exact proof revision and hashes');
  const proof = read(object(ctx.dir, row.manifestHash));
  must(proof.mediaHash === row.mediaHash, 'Wrong media in panel manifest');
  return auditPanels(proof, object(ctx.dir, row.mediaHash), request.layouts, name =>
    object(ctx.dir, ctx.requireSource(name, art, true).sha256));
}
