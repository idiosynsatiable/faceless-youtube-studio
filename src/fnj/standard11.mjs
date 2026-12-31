import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const STANDARD = 11;
export const CHECKS = ['squash-stretch','anticipation','staging','pose-to-pose','follow-through','slow-in-out','arcs','secondary-action','timing','exaggeration','solid-drawing','appeal','reference','keys','drawn-breakdowns','exposures','voice-and-mouth','composite','playback','likeness','motion','audible-voice','visible-lip-sync','story','captions','audio'];
export const REGRESSIONS = ['flap-head','jack-hat-ears','jack-left-eye','jack-right-watch','waffle-left-mechanical','scale-color','voice-substitution','pasted-mouth','jitter-freeze','interpolation','static-camera-filler','burned-captions','platonic-continuity','old-pilot-reuse','false-completion'];
export const SEQUENCE_INDEX = Object.freeze(Object.fromEntries([...[...Array(48)].map((_,i)=>['P'+String(i+1).padStart(2,'0'),i+8]),...[...Array(13)].map((_,i)=>['I'+String(i+1).padStart(2,'0'),i+56]),...[...Array(24)].map((_,i)=>['A'+String(i+1).padStart(2,'0'),i+69])]));
export const RETIRED = ['P17','I09','I11','I03'];
const requiredRoles = ['directive','sequence-index','scale-guide','flap-guide','jack-guide','color-guide','angles-guide','cast-atlas','story','shot-register','cue-register'];
const isId = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(x);
const isText = x => typeof x === 'string' && x.trim().length > 0;
const isHash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const invariant = (condition, message) => { if (!condition) throw new Error(message); };
export function sha(file) {
  const h = createHash('sha256'), fd = fs.openSync(file, 'r'), b = Buffer.alloc(1024*1024);
  try { let n; while ((n = fs.readSync(fd,b,0,b.length,null))) h.update(b.subarray(0,n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
export function relativeFile(root, name) {
  invariant(isText(name) && !path.isAbsolute(name) && !name.split(/[\\/]/).includes('..'), 'unsafe relative file');
  const base = fs.realpathSync(root), candidate = path.resolve(base,name), actual = fs.realpathSync(candidate);
  invariant(actual.startsWith(base+path.sep) && actual === candidate && fs.statSync(actual).isFile(), 'file escapes root or is not regular: '+name);
  invariant(fs.statSync(actual).size > 0, 'empty file: '+name);
  return actual;
}
export function pngDrawing(file){
  const b=Buffer.alloc(24),fd=fs.openSync(file,'r');try{invariant(fs.readSync(fd,b,0,24,0)===24&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&b.toString('ascii',12,16)==='IHDR'&&b.readUInt32BE(16)>0&&b.readUInt32BE(20)>0,'source drawing is not a PNG image');}finally{fs.closeSync(fd);}
}
function saveExclusive(file, data) {
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  fs.writeFileSync(file, JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
}
export function stateRoot() { return path.resolve(process.env.FNJ_STATE_ROOT || '/var/lib/faceless-studio/fnj-standard11'); }
function projectPath(root, userId, projectId) {
  invariant(isId(userId)&&isId(projectId),'invalid project identity');
  return path.join(root,userId,projectId);
}
export function isFnjProject(scope = {}) {
  const {userId,projectId,title,metadata,series,inputs=[]}=scope;
  if (series === 'FNJ' || /flap[\s_-]*n[\s_-]*jack|(?:^|[^a-z0-9])fnj(?:$|[^a-z0-9])|nobody gets off|time to heel|three blind bats/i.test([title,projectId,JSON.stringify(metadata??''),...inputs].join(' '))) return true;
  if (isId(userId)&&isId(projectId)) {
    // Permission/IO failures are not equivalent to absence.
    try { fs.statSync(projectPath(stateRoot(),userId,projectId)); return true; } catch (e) { if(e.code!=='ENOENT') throw e; }
  }
  return false;
}
export const LEGACY_BLOCK = 'STANDARD_11_REQUIRED: FNJ must use the local Standard 11 workflow; generic render, narration and upload are prohibited.';
export function rejectLegacy(scope) { if (isFnjProject(scope)) throw new Error(LEGACY_BLOCK); }

// Explicit trusted operator action, not a production job. No private media go into Git.
export function registerProject(root,userId,projectId){
  const dir=projectPath(root,userId,projectId);fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,'registered.json');if(!fs.existsSync(file))saveExclusive(file,{standard:STANDARD,userId,projectId,registeredAt:new Date().toISOString()});
  return dir;
}
export function lockCanon(root, specFile, assetRoot) {
  const spec=read(specFile);
  invariant(spec.standard===STANDARD && isId(spec.userId) && isId(spec.projectId) && isId(spec.episode) && spec.creatorApproved===true,'creator-approved Standard 11 specification required');
  invariant(Array.isArray(spec.assets) && Array.isArray(spec.cast) && spec.cast.includes('Jack') && spec.cast.includes('Flap'),'approved cast and assets required');
  invariant(new Set(spec.cast).size===spec.cast.length && spec.cast.every(isId),'invalid cast');
  invariant(isId(spec.revision),'canon revision required');
  const dir=registerProject(root,spec.userId,spec.projectId);
  invariant(!fs.existsSync(path.join(dir,'canon.json')),'canon already locked; do not overwrite');
  const assets=Object.create(null), roles=new Set();
  for(const a of spec.assets) {
    invariant(isId(a.id)&&!Object.hasOwn(assets,a.id)&&isText(a.role)&&isText(a.version)&&isHash(a.sha256),'asset id, version and creator-approved hash required');
    const source=relativeFile(assetRoot,a.file);
    invariant(sha(source)===a.sha256,'approved asset hash mismatch: '+a.id);
    const dest=path.join(dir,'objects',a.sha256);
    fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
    if(!fs.existsSync(dest)) fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
    invariant(sha(dest)===a.sha256,'vault object hash mismatch');
    assets[a.id]={role:a.role,version:a.version,sha256:a.sha256,speaker:a.speaker};
    roles.add(a.role);
  }
  for(const role of requiredRoles) invariant(roles.has(role),'missing canon asset: '+role);
  for(const c of spec.cast) {
    invariant(Object.values(assets).some(a=>a.role==='model-sheet'&&a.speaker===c),'missing model sheet: '+c);
    invariant(Object.values(assets).some(a=>a.role==='voice-reference'&&a.speaker===c),'missing original voice: '+c);
  }
  const shots=spec.shots, cues=spec.cues;
  invariant(Array.isArray(shots)&&shots.length&&Array.isArray(cues),'approved shot and cue registers required');
  invariant(new Set(shots.map(s=>s.id)).size===shots.length && shots.every(s=>isId(s.id)&&Number.isInteger(s.scene)&&s.scene>0&&Array.isArray(s.cast)&&s.cast.every(c=>spec.cast.includes(c))&&typeof s.moving==='boolean'),'invalid shot register');
  invariant(new Set(cues.map(c=>c.id)).size===cues.length&&cues.every(c=>isId(c.id)&&shots.some(s=>s.id===c.shot)&&spec.cast.includes(c.speaker)&&isText(c.text)),'invalid cue register');
  if(spec.episode==='E01') invariant([...new Set(shots.map(s=>s.scene))].join(',')==='1,2,3,4,5,6,7,8,9','pilot requires nine ordered scenes');
  const lockedShots=Object.values(assets).find(a=>a.role==='shot-register');const lockedCues=Object.values(assets).find(a=>a.role==='cue-register');
  invariant(digest(read(path.join(dir,'objects',lockedShots.sha256)))===digest(shots)&&digest(read(path.join(dir,'objects',lockedCues.sha256)))===digest(cues),'approved registers do not match specification');
  const canon={standard:STANDARD,userId:spec.userId,projectId:spec.projectId,episode:spec.episode,revision:spec.revision,cast:spec.cast,assets,shots,cues,lockedAt:new Date().toISOString()};
  saveExclusive(path.join(dir,'canon.json'),canon);
  fs.chmodSync(path.join(dir,'canon.json'),0o400);
  return canon;
}

function probe(file, expected, tools) {
  const run=(bin,args)=>{ const r=spawnSync(bin,args,{encoding:'utf8',maxBuffer:64*1024*1024,timeout:900000}); invariant(r.status===0&&!r.error,'media tool failed: '+(r.error?.message||r.stderr?.slice(-500))); return r.stdout; };
  const data=JSON.parse(run(tools.ffprobe,['-v','error','-show_streams','-show_frames','-show_entries','stream=codec_type,width,height,r_frame_rate,avg_frame_rate,field_order,sample_rate:frame=media_type,best_effort_timestamp_time,nb_samples','-of','json',file]));
  const v=data.streams.filter(s=>s.codec_type==='video'),a=data.streams.filter(s=>s.codec_type==='audio');
  invariant(v.length===1&&a.length===1,'need one video and one audio stream');
  invariant(v[0].width>=1920&&v[0].height>=1080&&v[0].width*9===v[0].height*16&&v[0].field_order==='progressive'&&v[0].r_frame_rate==='30/1'&&v[0].avg_frame_rate==='30/1','not native-target 16:9 progressive 30 CFR');
  const video=data.frames.filter(f=>f.media_type==='video'),audio=data.frames.filter(f=>f.media_type==='audio');
  invariant(video.length===expected,'decoded frame count mismatch');
  invariant(video.every((f,i)=>Number.isFinite(Number(f.best_effort_timestamp_time))&&Math.abs(Number(f.best_effort_timestamp_time)-i/30)<0.0006),'frame timestamps not CFR from zero');
  invariant(a[0].sample_rate==='48000'&&audio.reduce((n,f)=>n+Number(f.nb_samples),0)===expected*1600,'48kHz exact sample count mismatch');
  let sample=0; for(const f of audio){invariant(Math.abs(Number(f.best_effort_timestamp_time)-sample/48000)<0.0006,'audio gap/drift');sample+=Number(f.nb_samples);}
  // Decode all picture/audio. Frame hashes are decoded-content evidence, not drawing authorship.
  const decoded=run(tools.ffmpeg,['-v','error','-xerror','-i',file,'-map','0:v:0','-an','-f','framemd5','-']);
  run(tools.ffmpeg,['-v','error','-xerror','-i',file,'-map','0:a:0','-vn','-f','null','-']);
  const hashes=decoded.split('\n').filter(l=>/^\s*\d+,/.test(l)).map(l=>l.split(',').at(-1).trim());
  invariant(hashes.length===expected,'frame hash count mismatch');
  return hashes;
}
export function verifyRevision(root,userId,projectId,revisionDir,{ffprobe='/usr/bin/ffprobe',ffmpeg='/usr/bin/ffmpeg'}={}) {
  const errors=[], dir=projectPath(root,userId,projectId);
  let manifestHash=null, mediaHash=null, technical=false, independent=false, manifest;
  let nextShot=null;
  try {
    const canon=read(path.join(dir,'canon.json'));
    for(const a of Object.values(canon.assets)) invariant(sha(path.join(dir,'objects',a.sha256))===a.sha256,'locked asset mutated');
    const manifestFile=relativeFile(revisionDir,'manifest.json'); manifest=read(manifestFile);manifestHash=sha(manifestFile);
    invariant(manifest.standard===STANDARD&&manifest.canonHash===digest(canon)&&isId(manifest.revision)&&isText(manifest.producer),'wrong canon/revision');
    invariant(manifest.fps==='30/1'&&manifest.audioRate===48000&&manifest.method==='drawn-2d'&&manifest.burnedCaptions===false&&manifest.paidApis===false,'wrong production settings');
    const expected=manifest.frameCount;
    invariant(Number.isInteger(expected)&&expected>0&&(canon.episode!=='E01'||expected===18000),'invalid frame total');
    invariant(Array.isArray(manifest.frames)&&manifest.frames.length===expected,'incomplete frame ledger');
    invariant(Array.isArray(manifest.shots)&&manifest.shots.length===canon.shots.length,'shot registry mismatch');
    invariant(Array.isArray(manifest.drawings)&&Array.isArray(manifest.cues),'missing drawings/cues');
    const drawings=new Map(),drawingHashes=new Set();
    for(const d of manifest.drawings){
      invariant(isId(d.id)&&!drawings.has(d.id)&&['key','breakdown','inbetween','background','effect','lettering'].includes(d.kind)&&isHash(d.sha256)&&isText(d.author)&&isText(d.source)&&isId(d.shot)&&d.revision===manifest.revision&&d.method==='drawn-2d','unverified source drawing');
      const drawingFile=relativeFile(revisionDir,d.file);
      invariant(sha(drawingFile)===d.sha256&&!drawingHashes.has(d.sha256),'duplicate/mutated drawing: '+d.id);pngDrawing(drawingFile);
      drawingHashes.add(d.sha256);drawings.set(d.id,d);
    }
    let end=0;let prior=null;const used=new Set();
    for(let s=0;s<canon.shots.length;s++){
      const shot=manifest.shots[s],approved=canon.shots[s]; nextShot=shot?.id??approved.id;
      invariant(shot.id===approved.id&&shot.scene===approved.scene&&shot.start===end&&Number.isInteger(shot.end)&&shot.end>shot.start&&shot.end<=expected,'wrong shot order/range');
      invariant(Array.isArray(shot.references)&&shot.references.length&&shot.references.every(r=>typeof r==='string'&&Object.hasOwn(SEQUENCE_INDEX,r)&&!RETIRED.includes(r)),'retired/missing sequence reference');
      if(canon.episode==='E01'&&shot.scene===5) invariant(shot.references.includes('I05')&&shot.references.includes('A10'),'Three Blind Bats requires pages 60 and 78');
      invariant(shot.storyHash===Object.values(canon.assets).find(a=>a.role==='story').sha256,'story drift');
      for(let i=shot.start;i<shot.end;i++){
        const f=manifest.frames[i]; invariant(f.frame===i&&f.shot===shot.id&&f.scene===shot.scene&&f.revision===manifest.revision&&isText(f.purpose)&&Array.isArray(f.layers)&&f.layers.length,'frame ledger mismatch '+i);
        const layers=new Set();for(const l of f.layers){ invariant(isId(l.layer)&&!layers.has(l.layer)&&drawings.has(l.drawing)&&drawings.get(l.drawing).shot===shot.id,'missing/duplicate layer at '+i);layers.add(l.layer);used.add(l.drawing);}
        for(const c of approved.cast) invariant(f.layers.some(l=>l.layer==='actor-'+c),'missing approved actor '+c+' at '+i);
        if(i===shot.start) invariant(f.exposure==='new','shot must start with new exposure');
        const same=prior&&JSON.stringify(f.layers)===JSON.stringify(prior.layers);
        if(f.exposure==='hold'||f.exposure==='two') invariant(same&&i>shot.start&&isText(f.holdReason)&&isText(f.exitPose)&&(f.exposure!=='two'||prior.exposure==='new'),'unjustified hold/two at '+i);
        else invariant(f.exposure==='new'&&!same,'unplanned duplicate at '+i);
        prior=f;
      }
      if(approved.moving) invariant([...drawings.values()].some(d=>d.shot===shot.id&&d.kind==='breakdown')&&[...drawings.values()].some(d=>d.shot===shot.id&&d.kind==='inbetween'),'missing drawn breakdown/inbetween: '+shot.id);
      end=shot.end;
    }
    invariant(end===expected&&used.size===drawings.size,'unaccounted frames/drawings');
    invariant(manifest.cues.length===canon.cues.length,'cue registry mismatch');
    const visible=new Set();
    for(const c of canon.cues){
      const take=manifest.cues.find(x=>x.id===c.id),shot=manifest.shots.find(s=>s.id===c.shot);
      invariant(take&&take.speaker===c.speaker&&take.text===c.text&&take.shot===c.shot&&take.start>=shot.start&&take.end<=shot.end&&Number.isInteger(take.start)&&Number.isInteger(take.end)&&take.end>take.start,'dialogue changed or missing: '+c.id);
      const voice=canon.assets[take.voiceReference];
      invariant(voice?.role==='voice-reference'&&voice.speaker===c.speaker&&voice.sha256===take.voiceReferenceHash&&take.route==='original-approved-local'&&take.speed===1,'voice substitution: '+c.id);
      const recordingFile=relativeFile(revisionDir,take.recording);invariant(isHash(take.recordingHash)&&sha(recordingFile)===take.recordingHash,'missing or changed performance');
      const audioCheck=spawnSync(ffprobe,['-v','error','-select_streams','a:0','-show_entries','stream=sample_rate','-of','default=nw=1:nk=1',recordingFile],{encoding:'utf8',timeout:30000});invariant(audioCheck.status===0&&audioCheck.stdout.trim()==='48000','performance is not valid 48kHz audio');
      invariant(Array.isArray(take.phonemes)&&take.phonemes.length,'missing phoneme map');
      let pos=take.start;for(const p of take.phonemes){ invariant(p.start===pos&&Number.isInteger(p.end)&&p.end>pos&&isText(p.phoneme)&&isText(p.mouth)&&['integrated','offscreen'].includes(p.kind),'phoneme coverage failure');pos=p.end; if(p.kind==='integrated')for(let i=p.start;i<p.end;i++){const f=manifest.frames[i];invariant(f?.mouths?.[c.speaker]===p.mouth&&f.layers.some(l=>l.layer==='actor-'+c.speaker),'mouth mismatch at '+i);visible.add(i);}}
      invariant(pos===take.end,'phoneme gap');
    }
    invariant(new Set(manifest.cues.map(c=>c.id)).size===canon.cues.length,'duplicate cue');
    // Older 30 fps manifests omit type. When present it must match visible speech.
    for(const f of manifest.frames) if(f.type!==undefined) {
      invariant(visible.has(f.frame)?f.type==='dialogue':['action','reaction'].includes(f.type),'wrong frame type at '+f.frame);
    }
    const caption=relativeFile(revisionDir,manifest.captions);invariant(sha(caption)===manifest.captionHash,'caption hash mismatch');
    const media=relativeFile(revisionDir,manifest.media);mediaHash=sha(media);invariant(mediaHash===manifest.mediaHash,'media hash mismatch');
    const hashes=probe(media,expected,{ffprobe,ffmpeg});
    for(let i=1;i<expected;i++) if(manifest.frames[i].exposure==='new') invariant(hashes[i]!==hashes[i-1],'decoded unexpected freeze at '+i);
    invariant(sha(media)===mediaHash&&sha(manifestFile)===manifestHash,'revision changed during check');
    technical=true;nextShot=null;
    // Separate trusted operator record, never accept a PASS supplied by the render manifest.
    const review=read(path.join(dir,'reviews',manifest.revision+'.json'));
    invariant(review.manifestHash===manifestHash&&review.mediaHash===mediaHash&&isText(review.reviewer)&&review.reviewer!==manifest.producer&&isText(review.date),'review missing, stale or not independent');
    invariant(review.actingBenchmark==='P13'&&isText(review.benchmarkEvidence),'missing P13 acting comparison');
    invariant(Array.isArray(review.shots)&&review.shots.length===manifest.shots.length,'incomplete review');
    for(const s of manifest.shots){
      nextShot=s.id;const row=review.shots.find(r=>r.id===s.id);
      const required=['reference','keys','drawn-breakdowns','exposures','composite','playback','likeness','motion','story'];
      if(manifest.cues.some(c=>c.shot===s.id))required.push('audible-voice','audio');
      if(manifest.frames.slice(s.start,s.end).some(f=>visible.has(f.frame)))required.push('voice-and-mouth','visible-lip-sync');
      for(const check of CHECKS){
        const item=row?.checks?.[check];
        invariant(item&&['pass','na'].includes(item.status)&&isText(item.evidence)&&!(item.status==='na'&&required.includes(check)),'OPEN/FIX review: '+s.id+'/'+check);
      }
    }
    for(const id of REGRESSIONS){const r=review.regressions?.[id];invariant(r?.status==='pass'&&isText(r.evidence),'OPEN regression: '+id);}
    ensureDefectsClosed(dir,manifest.revision,manifestHash,mediaHash);
    independent=true;nextShot=null;
  } catch(e){errors.push(e.message);}
  return {standard:STANDARD,revision:manifest?.revision??null,manifestHash,mediaHash,technical,independent,reviewReady:technical&&independent,releaseAllowed:false,nextShot,errors,checkedAt:new Date().toISOString()};
}
export function recordDefect(root,userId,projectId,defectFile){
  const d=read(defectFile);invariant(isId(d.id)&&isId(d.revision)&&['OPEN','FIX','PASS'].includes(d.status)&&Number.isInteger(d.start)&&Number.isInteger(d.end)&&d.start>=0&&d.end>d.start&&isText(d.evidence)&&isText(d.reviewer)&&isText(d.correction),'invalid defect event');
  const file=path.join(projectPath(root,userId,projectId),'defects',d.id+'-'+Date.now()+'-'+Math.random().toString(36).slice(2)+'.json');saveExclusive(file,{...d,recordedAt:new Date().toISOString()});
}
function ensureDefectsClosed(dir,revision,manifestHash,mediaHash){
  const folder=path.join(dir,'defects');if(!fs.existsSync(folder))return;
  const latest=new Map();for(const file of fs.readdirSync(folder).sort()){const d=read(path.join(folder,file));latest.set(d.id,d);}
  for(const d of latest.values())invariant(d.status==='PASS'&&d.revision===revision&&d.manifestHash===manifestHash&&d.mediaHash===mediaHash,'unresolved defect: '+d.id);
}
export function saveReview(root,userId,projectId,reviewFile){
  const r=read(reviewFile);invariant(isId(r.revision)&&isHash(r.manifestHash)&&isHash(r.mediaHash)&&isText(r.reviewer),'invalid independent review');
  saveExclusive(path.join(projectPath(root,userId,projectId),'reviews',r.revision+'.json'),r);
}
export function checkpoint(root,userId,projectId,result){
  invariant(isId(result.revision),'no revision to checkpoint');
  saveExclusive(path.join(projectPath(root,userId,projectId),'checkpoints',result.revision+'-'+Date.now()+'-'+Math.random().toString(36).slice(2)+'.json'),result);
}
export function canonicalDigest(canon){return digest(canon);}
