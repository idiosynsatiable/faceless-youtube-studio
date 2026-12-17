import { spawn } from 'node:child_process';
import { loadStudioOpenAIKey } from '@/lib/openai-connection';

async function launch() {
  const key = await loadStudioOpenAIKey().catch(() => '');
  if (!key) console.warn('[studio-check] OpenAI connection unavailable. Continuing without generation.');
  const child = spawn('bash', ['scripts/start-studio.sh'], {
    env: { ...process.env, STUDIO_VAULT_BOOT:'done', ...(key ? { OPENAI_API_KEY:key } : {}) },
    stdio:'inherit'
  });
  for (const name of ['SIGTERM','SIGINT'] as const) process.on(name,()=>child.kill(name));
  child.on('error',()=>{ process.exitCode=1; });
  child.on('exit',code=>{ process.exitCode=code ?? 1; });
}
void launch().catch(()=>{ console.error('Studio startup unavailable'); process.exitCode=1; });
