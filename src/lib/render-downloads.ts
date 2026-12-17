import path from 'node:path';
import { validateInputPath } from '@/worker/path-allowlist';

export function outputDownloadUrl(absolutePath: string): string | null {
  const root = path.resolve(/* turbopackIgnore: true */ process.env.WORKER_OUTPUT_ROOT ?? '/var/lib/faceless-studio/exports');
  const { ok, resolved } = validateInputPath(absolutePath, [root]);
  if (!ok || !resolved) return null;
  const relative = path.relative(root, resolved).split(path.sep).join('/');
  return `/api/render/files?path=${encodeURIComponent(relative)}`;
}
