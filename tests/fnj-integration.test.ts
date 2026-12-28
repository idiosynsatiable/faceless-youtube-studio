import { describe, expect, it, vi } from 'vitest';
import { hydrateRenderRequest } from '../src/worker/render-hydrator';
import { hydrateUploadRequest } from '../src/worker/job-hydrator';
import { runAssemblyJob } from '../src/worker/job-runner';
import { uploadVideoToYouTube } from '../src/worker/youtube-uploader';
import { planVideoAssembly } from '../src/lib/video-assembler';
import type { WorkerConfig } from '../src/worker/types';

const config: WorkerConfig = {inputsAllowlist:['/tmp/inputs'],outputsRoot:'/tmp/exports',ffmpegBinary:'/usr/bin/ffmpeg',jobTimeoutMs:1000,concurrency:1};
describe('Standard 11 live entry points fail closed',()=>{
  it('refuses generic render before scanning asset folder',async()=>{
    const readdir=vi.fn(async()=>[]),stat=vi.fn();
    const result=await hydrateRenderRequest({kind:'render',id:'job',userId:'user12345',projectId:'project12345',title:'FlapNJack Adventures',durationMinutes:10,shortsCount:0,storyboardScenes:9,style:'cinematic-clean',enqueuedAt:'2026-12-27'}, {config,fsImpl:{readdir,stat}});
    expect(result.ok).toBe(false);expect(readdir).not.toHaveBeenCalled();
  });
  it('refuses a queued owner-autopilot FNJ upload before scanning assets',async()=>{
    const readdir=vi.fn(async()=>[]),stat=vi.fn();
    const result=await hydrateUploadRequest({id:'job',videoProjectId:'project12345',authorization:'owner_autopilot',privacyStatus:'public',enqueuedAt:'2026-12-27'}, {config,prisma:{videoProject:{findUnique:async()=>({id:'project12345',userId:'user12345',title:'Nobody Gets Off',storyboardJson:{},metadataJson:{}})}},fsImpl:{readdir,stat}});
    expect(result.ok).toBe(false);expect(readdir).not.toHaveBeenCalled();
  });
  it('blocks direct generic assembly before invoking FFmpeg',async()=>{
    const spawn=vi.fn();
    const result=await runAssemblyJob({id:'job',scope:{userId:'user12345',projectId:'project12345',baseFilename:'FNJ-01'},inputs:[],plan:planVideoAssembly({title:'FNJ-01',durationMinutes:10,shortsCount:0,storyboardScenes:9,style:'cinematic-clean'}),enqueuedAt:'2026-12-27'},{config,spawn});
    expect(result.status).toBe('rejected');expect(spawn).not.toHaveBeenCalled();
  });
  it('blocks direct FNJ upload before any network or media access',async()=>{
    const fetcher=vi.fn();
    const result=await uploadVideoToYouTube({filePath:'/nonexistent.mp4',refreshToken:'fixture',title:'FlapNJack',description:'',tags:[],categoryId:'1',privacyStatus:'private'},fetcher);
    expect(result.ok).toBe(false);if(!result.ok)expect(result.reason).toBe('release_blocked');expect(fetcher).not.toHaveBeenCalled();
  });
});
