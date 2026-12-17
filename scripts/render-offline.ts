// Local, render-only entry point for reviewed original scripts. No Redis or API calls.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { autonomousRenderPlan, AUTONOMOUS_WORKSPACE_ID, renderQueueInput } from '../src/lib/render-input';
import { hydrateRenderRequest } from '../src/worker/render-hydrator';
import { runAssemblyJob } from '../src/worker/job-runner';

const input = autonomousRenderPlan.omit({ voice: true }).extend({
  title: z.string().trim().min(2).max(100),
  shorts: z.array(z.number().int().min(1)).min(1).max(4)
}).strict();

async function render() {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination) throw new Error('Usage: npm run render:offline -- episode.json output-directory');
  if ((await fs.stat(source)).size > 100000) throw new Error('Use a script smaller than 100 KB.');
  const { title, ...plan } = input.parse(JSON.parse(await fs.readFile(source,'utf8')));
  if (new Set(plan.shorts).size !== plan.shorts.length) throw new Error('Choose distinct scenes for each Short.');
  const id = randomUUID();
  const values = renderQueueInput.parse({
    title, userId: AUTONOMOUS_WORKSPACE_ID, projectId: id, style: 'cinematic-clean',
    durationMinutes: 2, shortsCount: plan.shorts.length, shortDurationSeconds: 30,
    script: plan.scenes.map(s => s.narration).join('\n\n'), storyboardScenes: plan.scenes.length,
    autonomousPlan: { ...plan, voice: 'offline' }
  });
  const root = path.resolve(destination);
  await fs.mkdir(root,{recursive:true});
  const scratch = await fs.mkdtemp(path.join(root,'inputs-'));
  const config = { inputsAllowlist:[scratch], outputsRoot:root, concurrency:1, jobTimeoutMs:300000,
    ffmpegBinary:process.env.FFMPEG_BINARY || '/usr/bin/ffmpeg',
    ffprobeBinary:process.env.FFPROBE_BINARY || '/usr/bin/ffprobe' };
  let generatedDir: string | undefined;
  try {
    const request = { ...values, kind:'render' as const, id, enqueuedAt:new Date().toISOString() };
    // Optional original, center-framed artwork next to the JSON, in <episode>.shots/shot-01.png etc.
    const art = source.replace(/\.json$/i,'')+'.shots';
    const folder = path.join(scratch,values.userId,id);
    await fs.mkdir(folder,{recursive:true});
    for (let n=1;n<=plan.scenes.length;n++) {
      const name = 'shot-'+String(n).padStart(2,'0')+'.png';
      const file = path.join(art,name);
      const stat = await fs.lstat(file).catch((e:NodeJS.ErrnoException) => {if(e.code!=='ENOENT') throw e; return null;});
      if (!stat) continue;
      if (!stat.isFile() || stat.size > 12000000) throw new Error('Use a regular PNG under 12 MB for '+name);
      await fs.copyFile(file,path.join(folder,name));
    }
    const result = await hydrateRenderRequest(request,{config});
    if (!result.ok) throw new Error(result.detail);
    generatedDir = result.generatedDir;
    if (result.job.plan.shortClips.length !== plan.shorts.length)
      throw new Error('Selected clips overlap or are too short. Space the starts at least eight spoken seconds apart.');
    const outcome = await runAssemblyJob(result.job,{config, generatedDir});
    console.log(JSON.stringify(outcome,null,2));
    if (outcome.status !== 'completed' || !outcome.quality?.passed) process.exitCode=1;
  } finally {
    if (generatedDir) await fs.rm(generatedDir, { recursive: true, force: true });
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
render().catch(error=>{console.error(error instanceof Error ? error.message : 'Render failed.');process.exitCode=1;});
