import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {lockCanon,canonicalDigest,verifyRevision,saveReview,recordDefect,checkpoint,sha,isFnjProject,rejectLegacy,CHECKS,REGRESSIONS,SEQUENCE_INDEX} from '../src/fnj/standard11.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'fnj11-'));
const assets=path.join(root,'assets'),state=path.join(root,'state'),rev=path.join(root,'revision');fs.mkdirSync(assets);fs.mkdirSync(rev);
process.env.FNJ_STATE_ROOT=state;
const write=(dir,name,v)=>{const f=path.join(dir,name);fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v));return f;};
const shots=[{id:'s1',scene:1,cast:['Jack','Flap'],moving:true}];
const cues=[{id:'line1',shot:'s1',speaker:'Jack',text:'Test fixture'}];
const roles=['directive','sequence-index','scale-guide','flap-guide','jack-guide','color-guide','angles-guide','cast-atlas','story','shot-register','cue-register','model-sheet','model-sheet','voice-reference','voice-reference'];
const spec={standard:11,userId:'user12345',projectId:'project12345',episode:'E02',revision:'canon1',creatorApproved:true,cast:['Jack','Flap'],shots,cues,assets:roles.map((role,i)=>{const id='asset'+i,file=id+'.txt';const f=write(assets,file,role==='shot-register'?shots:role==='cue-register'?cues:'synthetic fixture '+id);return {id,file,role,sha256:sha(f),version:'fixture',speaker:i>=11?(i%2?'Jack':'Flap'):undefined};})};
// asset13 = Jack voice, asset14 = Flap voice
const specFile=write(root,'spec.json',spec);
const canon=lockCanon(state,specFile,assets);
const canonHash=canonicalDigest(canon);
const revision='cut1';
const drawings=[];
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=30:duration=0.2','-frames:v','6','-threads','1','-y',path.join(rev,'draw-%d.png')]);
for(let i=0;i<3;i++) for(const actor of ['Jack','Flap']){
 const id=actor+i,file='draw-'+(i*2+(actor==='Jack'?1:2))+'.png';const f=path.join(rev,file);
 drawings.push({id,file,sha256:sha(f),author:'fixture',source:'fixture',revision,shot:'s1',kind:['key','breakdown','inbetween'][i],method:'drawn-2d'});
}
const media=path.join(rev,'fixture.mov');
// Synthetic test signal only, not artwork or content approval.
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=30:duration=0.1','-f','lavfi','-i','anullsrc=r=48000:cl=mono','-t','0.1','-c:v','libx264','-preset','ultrafast','-c:a','pcm_s16le','-y',media]);
const recording=path.join(rev,'take.wav');execFileSync('ffmpeg',['-v','error','-i',media,'-vn','-c:a','pcm_s16le','-y',recording]);
const captions=write(rev,'captions.srt','1\n00:00:00,000 --> 00:00:00,100\nTest fixture\n');
const base={standard:11,canonHash,revision,producer:'producer',fps:'30/1',audioRate:48000,method:'drawn-2d',burnedCaptions:false,paidApis:false,frameCount:3,drawings,captions:'captions.srt',captionHash:sha(captions),media:'fixture.mov',mediaHash:sha(media),shots:[{id:'s1',scene:1,start:0,end:3,references:['P13'],storyHash:spec.assets[8].sha256}],frames:[0,1,2].map(i=>({frame:i,scene:1,shot:'s1',revision,purpose:'fixture',exposure:'new',layers:['Jack','Flap'].map(c=>({layer:'actor-'+c,drawing:c+i})),mouths:{Jack:'A'}})),cues:[{...cues[0],start:0,end:3,voiceReference:'asset13',voiceReferenceHash:spec.assets[13].sha256,route:'original-approved-local',speed:1,recording:'take.wav',recordingHash:sha(recording),phonemes:[{start:0,end:3,phoneme:'A',mouth:'A',kind:'integrated'}]}]};
const mf=path.join(rev,'manifest.json');
function run(mutate=()=>{}){const m=structuredClone(base);mutate(m);write(rev,'manifest.json',m);return verifyRevision(state,spec.userId,spec.projectId,rev);}
function fails(name,mutate,pattern){test(name,()=>{const r=run(mutate);assert.equal(r.technical,false);assert.match(r.errors[0],pattern);assert.equal(r.releaseAllowed,false);});}
test('sequence index and registered project routing',()=>{assert.equal(Object.keys(SEQUENCE_INDEX).length,85);assert.equal(SEQUENCE_INDEX.I05,60);assert.equal(SEQUENCE_INDEX.A10,78);assert.equal(SEQUENCE_INDEX.P13,20);assert.equal(isFnjProject({userId:spec.userId,projectId:spec.projectId,title:'renamed'}),true);assert.throws(()=>rejectLegacy({title:'Flap-N-Jack Adventures'}));assert.equal(isFnjProject({title:'unrelated documentary'}),false);});
test('persistent canon cannot be overwritten',()=>assert.throws(()=>lockCanon(state,specFile,assets),/already locked/));
fails('wrong canon revision',m=>m.canonHash='bad',/wrong canon/);
fails('wrong FPS',m=>m.fps='60/1',/production settings/);
fails('interpolation or 3D rejected',m=>m.method='interpolated',/production settings/);
fails('burned captions',m=>m.burnedCaptions=true,/production settings/);
fails('paid generation',m=>m.paidApis=true,/production settings/);
fails('missing timeline frame',m=>m.frames.pop(),/incomplete frame/);
fails('wrong shot order',m=>m.shots[0].scene=2,/wrong shot/);
fails('retired romantic sequence',m=>m.shots[0].references=['I09'],/retired\/missing/);
fails('unknown reference',m=>m.shots[0].references=['P99'],/retired\/missing/);
fails('changed story',m=>m.shots[0].storyHash='wrong',/story drift/);
fails('missing character layer',m=>m.frames[1].layers.pop(),/missing approved actor/);
fails('substituted drawing bytes',m=>m.drawings[0].sha256='a'.repeat(64),/duplicate\/mutated/);
fails('missing inbetweens',m=>m.drawings.forEach(d=>d.kind='key'),/missing drawn/);
fails('static camera frame reuse',m=>m.frames[1].layers=m.frames[0].layers,/unplanned duplicate/);
fails('unjustified hold',m=>m.frames[1].exposure='hold',/unjustified hold/);
fails('wrong speaker/voice identity',m=>m.cues[0].voiceReference='asset14',/voice substitution/);
fails('generic voice route',m=>m.cues[0].route='generic',/voice substitution/);
fails('sped-up dialogue',m=>m.cues[0].speed=1.2,/voice substitution/);
fails('incorrect lip sync',m=>m.frames[0].mouths.Jack='B',/mouth mismatch/);
fails('missing phoneme coverage',m=>m.cues[0].phonemes[0].end=2,/phoneme gap/);
fails('visible dialogue declared as action',m=>m.frames[0].type='action',/wrong frame type/);
fails('offscreen cue declared as visible dialogue',m=>{m.cues[0].phonemes[0].kind='offscreen';m.frames[0].type='dialogue';},/wrong frame type/);
fails('changed media',m=>m.mediaHash='a'.repeat(64),/media hash mismatch/);
test('actual FFmpeg decode passes technical gate but not independent review or release',()=>{const r=run();assert.equal(r.technical,true,JSON.stringify(r));assert.equal(r.independent,false);assert.equal(r.releaseAllowed,false);checkpoint(state,spec.userId,spec.projectId,r);});
test('active speech cannot be waived as inapplicable in a pilot review',()=>{
  const mutate=m=>{m.revision='visible';m.frames.forEach(f=>f.revision='visible');m.drawings.forEach(d=>d.revision='visible');};
  const r=run(mutate);
  assert.equal(r.technical,true);
  const checks=Object.fromEntries(CHECKS.map(k=>[k,{status:k==='visible-lip-sync'?'na':'pass',evidence:'synthetic test only'}]));
  const review={revision:'visible',manifestHash:r.manifestHash,mediaHash:r.mediaHash,reviewer:'reviewer',date:'fixture',
    actingBenchmark:'P13',benchmarkEvidence:'synthetic test only',shots:[{id:'s1',checks}]};
  saveReview(state,spec.userId,spec.projectId,write(root,'visible-review.json',review));
  const result=run(mutate);
  assert.equal(result.reviewReady,false);
  assert.match(result.errors[0],/visible-lip-sync/);
});
test('independent reviewer, exact revision and complete inspection required',()=>{const r=run();const review={revision,manifestHash:r.manifestHash,mediaHash:r.mediaHash,reviewer:'independent-fixture-reviewer',date:'fixture',actingBenchmark:'P13',benchmarkEvidence:'synthetic test only',shots:[{id:'s1',checks:Object.fromEntries(CHECKS.map(k=>[k,{status:'pass',evidence:'synthetic test only'}]))}],regressions:Object.fromEntries(REGRESSIONS.map(k=>[k,{status:'pass',evidence:'synthetic test only'}]))};const file=write(root,'review.json',review);saveReview(state,spec.userId,spec.projectId,file);const verified=run();assert.equal(verified.reviewReady,true,JSON.stringify(verified));assert.equal(verified.releaseAllowed,false);assert.throws(()=>saveReview(state,spec.userId,spec.projectId,file),/EEXIST/);const stale=run(m=>m.frames[0].purpose='changed');assert.equal(stale.technical,true);assert.match(stale.errors[0],/stale/);});
test('new unresolved defect reopens an otherwise reviewed cut',()=>{const defect=write(root,'defect.json',{id:'jack-watch',revision,status:'OPEN',start:0,end:1,evidence:'fixture',reviewer:'reviewer',correction:'restore right wrist'});recordDefect(state,spec.userId,spec.projectId,defect);assert.match(run().errors[0],/unresolved defect/);});
test('tampered canon object blocks all revisions',()=>{const p=path.join(state,spec.userId,spec.projectId,'objects',spec.assets[0].sha256);fs.writeFileSync(p,'tampered');assert.match(run().errors[0],/locked asset mutated/);});
