import path from 'node:path';
import { config } from '@/lib/config';
import { fileURLToPath } from 'node:url';
import { runAutonomyLoop } from '@/autonomy/index';
import { approvePendingFirecrawl } from '@/lib/firecrawl-handoff';
import { checkResearchOnce } from '@/lib/research-check';
import { runWorkerLoop } from '@/worker/index';

function log(message: string): void {
  process.stdout.write(`${new Date().toISOString()} [media-runner] ${message}\n`);
}

export async function runMediaRunner(): Promise<void> {
  const workerSignal = { aborted: false };
  for (const name of ['SIGTERM', 'SIGINT']) {
    process.on(name, () => {
      workerSignal.aborted = true;
      log(`received ${name}; draining worker and autonomy controller`);
    });
  }

  log('starting co-located FFmpeg worker + autonomous controller');
  const worker = runWorkerLoop({
    shutdownSignal: workerSignal,
    log: (message) => log(`[worker] ${message}`)
  });
  // A single pending request can be approved while its phone is offline.
  // Verification is independent of scheduled production and never publishes.
  void approvePendingFirecrawl().catch(() => log('Firecrawl receipt processing unavailable'));
  void checkResearchOnce().catch(() => log('Search check unavailable'));
  const autonomy = config.autonomy.enabled ? runAutonomyLoop() : Promise.resolve();

  await Promise.all([worker, autonomy]);
  log('media runner stopped cleanly');
}

const invokedAs = process.argv[1] ? path.resolve(process.argv[1]) : '';
const thisModule = path.resolve(fileURLToPath(import.meta.url));
if (invokedAs && invokedAs === thisModule) {
  runMediaRunner().catch((err) => {
    process.stderr.write(`[media-runner] fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exit(1);
  });
}
