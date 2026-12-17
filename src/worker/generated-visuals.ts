import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '@/lib/config';
import { generateEditorialImage } from '@/lib/openai-media';
import { animateEditorialImage } from '@/lib/runway-video';

export async function writeGeneratedVisuals(projectDir: string, prompts: string[]): Promise<string[]> {
  await fs.mkdir(projectDir, { recursive: true });
  const clean = prompts.map((prompt) => prompt.trim()).filter(Boolean);
  if (clean.length === 0) throw new Error('at least one visual prompt is required');
  const count = Math.max(3, Math.min(config.autonomy.maxVisuals, clean.length));
  const visuals: string[] = [];
  let clipAttempts = 0;
  for (let i = 0; i < count; i += 1) {
    const prompt = clean[i % clean.length];
    const imageBytes = await generateEditorialImage(prompt);
    if (config.production.runwayKey && clipAttempts < config.production.maxVideoClips) {
      clipAttempts++;
      try {
        const video = path.join(projectDir, `generated-${String(i + 1).padStart(2, '0')}.mp4`);
        await fs.writeFile(video, await animateEditorialImage(config.production.runwayKey, imageBytes, prompt));
        visuals.push(video);
        continue;
      } catch {
        // Fall back to an original still when video generation is unavailable.
      }
    }
    const image = path.join(projectDir, `generated-${String(i + 1).padStart(2, '0')}.png`);
    await fs.writeFile(image, imageBytes);
    visuals.push(image);
  }
  return visuals;
}
