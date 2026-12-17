import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';

const origin = 'https://api.dev.runwayml.com';
const task = z.object({
  status: z.string(),
  output: z.array(z.string()).optional()
});
const MAX_CLIP_BYTES = 40 * 1024 * 1024;

export async function animateEditorialImage(
  apiKey: string, image: Buffer, concept: string,
  fetcher: typeof fetch = fetch, wait: (ms: number) => Promise<unknown> = pause
): Promise<Buffer> {
  if (image.length > 3_600_000) throw new Error('The reference image exceeds the video provider limit.');
  const headers = { Authorization: `Bearer ${apiKey}`, 'X-Runway-Version': '2024-11-06' };
  const req = await fetcher(`${origin}/v1/image_to_video`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      model: 'gen4_turbo', ratio: '1280:720', duration: 5,
      promptImage: `data:image/png;base64,${image.toString('base64')}`,
      promptText: `Animate this original editorial illustration with a steady camera move and subtle depth. No new people, logos, or text. ${concept}`.slice(0, 900)
    })
  });
  if (!req.ok) throw new Error(`Runway video generation returned HTTP ${req.status}`);
  const { id } = z.object({ id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/) }).parse(await req.json());
  for (let attempt = 0; attempt < 18; attempt++) {
    await wait(5000);
    const reply = await fetcher(`${origin}/v1/tasks/${id}`, {
      headers, redirect: 'error', signal: AbortSignal.timeout(12_000)
    });
    if (!reply.ok) throw new Error(`Runway task status returned HTTP ${reply.status}`);
    const state = task.parse(await reply.json());
    if (state.status === 'FAILED' || state.status === 'CANCELLED') throw new Error('Runway could not generate this shot.');
    if (state.status !== 'SUCCEEDED') continue;
    const result = new URL(state.output?.[0] ?? '');
    if (result.protocol !== 'https:' || result.username || result.password || result.port ||
        !/(^|\.)(cloudfront\.net|runwayml\.com|runwayml\.cloud)$/.test(result.hostname)) {
      throw new Error('The video provider returned an unrecognized media host.');
    }
    const video = await fetcher(result, { redirect: 'error', signal: AbortSignal.timeout(45_000) });
    if (!video.ok || !video.body || Number(video.headers.get('Content-Length')) > MAX_CLIP_BYTES) {
      throw new Error('The generated clip could not be downloaded within the size limit.');
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = video.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_CLIP_BYTES) {
          await reader.cancel();
          throw new Error('The generated clip exceeded the size limit.');
        }
        parts.push(value);
      }
    } finally { reader.releaseLock(); }
    if (size === 0) throw new Error('The generated clip was empty.');
    return Buffer.concat(parts, size);
  }
  throw new Error('The video generation task did not finish within the polling limit.');
}
