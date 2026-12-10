import fs from 'node:fs/promises';
import path from 'node:path';
import type { RenderJobRequest } from '@/lib/queue-producer';
import type { AssetInput, WorkerConfig } from './types';
import { realSpawn } from './spawn';
import { generateNarration } from '@/lib/openai-media';

const PALETTES = {
  'cinematic-clean': ['0x101B2A', '0xD4AE6B'],
  cinematic: ['0x231927', '0xF4A47B'],
  punchy: ['0x1C1843', '0xD6F86C'],
  documentary: ['0x12332D', '0xABD8BF']
} as const;

function linesOf(words: string[], width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = '';
    }
    line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

function timestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  return `${new Date(ms).toISOString().slice(11, 19)},${String(ms % 1000).padStart(3, '0')}`;
}

export async function createScriptAssets(
  request: RenderJobRequest & { script: string },
  workDir: string,
  createVisuals: boolean,
  config: WorkerConfig,
  existingVisuals: (AssetInput | undefined)[] = []
): Promise<{ assets: AssetInput[]; sceneDurations: number[] }> {
  const words = request.script.split(/\s+/).filter(Boolean);
  const directed = request.autonomousPlan;
  const sceneCount = directed?.scenes.length ??
    Math.min(request.storyboardScenes, Math.max(1, Math.ceil(words.length / 28)), 16);
  const assets: AssetInput[] = [];
  const sceneDurations: number[] = [];
  const subtitles: string[] = [];
  const audioFiles: string[] = [];
  let elapsed = 0;

  async function ffmpeg(args: string[]): Promise<void> {
    const result = await realSpawn(config.ffmpegBinary, ['-y', '-loglevel', 'error', '-filter_threads', '2', ...args], {
      cwd: workDir, timeoutMs: Math.min(config.jobTimeoutMs, 60_000)
    });
    if (result.code !== 0) throw new Error(`Script media generation failed: ${result.stderr.trim().slice(0, 500)}`);
  }

  await fs.mkdir(workDir, { recursive: true });
  const [background, accent] = PALETTES[request.style];

  if (directed) {
    await fs.writeFile(path.join(workDir, 'cover.txt'), linesOf(directed.thumbnailText.split(/\s+/), 16).join('\n'));
    const filters = [
      `drawbox=x=68:y=76:w=1144:h=568:color=${accent}:t=5`,
      `drawbox=x=112:y=118:w=145:h=8:color=${accent}:t=fill`,
      'drawtext=textfile=cover.txt:expansion=none:fontcolor=white:fontsize=92:line_spacing=12:x=(w-tw)/2:y=(h-th)/2'
    ];
    await ffmpeg(['-f', 'lavfi', '-i', `color=c=${background}:s=1280x720`, '-vf', filters.join(','), '-frames:v', '1', '-threads', '1', 'cover.png']);
    assets.push({ path: path.join(workDir, 'cover.png'), role: 'cover', license: 'studio-generated' });
  }
  for (let index = 0; index < sceneCount; index += 1) {
    const scene = directed?.scenes[index];
    const sceneWords = scene?.narration.split(/\s+/).filter(Boolean) ??
      words.slice(Math.floor(index * words.length / sceneCount), Math.floor((index + 1) * words.length / sceneCount));
    const file = `scene-${index}`;
    const audio = `${file}.wav`;
    await fs.writeFile(path.join(workDir, `${file}.txt`), sceneWords.join(' '));
    if (directed?.voice === 'openai') {
      const raw = `${file}-voice.wav`;
      try {
        await fs.writeFile(path.join(workDir, raw), await generateNarration(sceneWords.join(' ')));
        await ffmpeg(['-protocol_whitelist', 'file', '-format_whitelist', 'wav', '-i', raw, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', audio]);
      } catch {
        // Provider outage falls back to the installed offline voice, keeping the production render usable.
        await ffmpeg(['-f', 'lavfi', '-i', `flite=textfile=${file}.txt:voice=slt`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', audio]);
      }
    } else {
      await ffmpeg(['-f', 'lavfi', '-i', `flite=textfile=${file}.txt:voice=slt`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', audio]);
    }
    const probe = await realSpawn(
      config.ffprobeBinary ?? path.join(path.dirname(config.ffmpegBinary), 'ffprobe'),
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', audio],
      { cwd: workDir, timeoutMs: 10_000 }
    );
    const seconds = Number(probe.stdout.trim());
    if (probe.code !== 0 || !Number.isFinite(seconds) || seconds <= 0) {
      throw new Error('The generated narration has no playable audio.');
    }
    audioFiles.push(audio);
    sceneDurations.push(seconds);
    const cueCount = Math.ceil(sceneWords.length / 8);
    for (let cue = 0; cue < cueCount; cue += 1) {
      const start = elapsed + seconds * cue * 8 / sceneWords.length;
      const end = elapsed + seconds * Math.min((cue + 1) * 8, sceneWords.length) / sceneWords.length;
      const caption = sceneWords.slice(cue * 8, (cue + 1) * 8).join(' ');
      subtitles.push(`${subtitles.length + 1}\n${timestamp(start)} --> ${timestamp(end)}\n${caption}\n`);
    }
    elapsed += seconds;

    if (directed && existingVisuals[index]) {
      assets.push(existingVisuals[index]!);
    } else if (directed || createVisuals) {
      const heading = linesOf((scene?.heading ?? request.title).split(/\s+/), 20).slice(0, 3).join('\n');
      const excerpt = linesOf(sceneWords.slice(0, 12), 27).slice(0, 4).join('\n');
      await fs.writeFile(path.join(workDir, 'heading.txt'), heading);
      await fs.writeFile(path.join(workDir, 'excerpt.txt'), excerpt);
      const image = `${file}.png`;
      const filters = [
        `drawbox=x=0:y=0:w=iw:h=8:color=${accent}:t=fill`,
        `drawbox=x=(iw-100)/2:y=176:w=100:h=3:color=${accent}:t=fill`,
        'drawtext=textfile=heading.txt:expansion=none:fontcolor=white:fontsize=34:line_spacing=8:x=(w-tw)/2:y=215',
        `drawtext=textfile=excerpt.txt:expansion=none:fontcolor=${accent}:fontsize=24:line_spacing=8:x=(w-tw)/2:y=400`,
        `drawbox=x=440:y=563:w=${Math.round(400 * (index + 1) / sceneCount)}:h=4:color=${accent}:t=fill`
      ];
      await ffmpeg(['-f', 'lavfi', '-i', `color=c=${background}:s=1280x720`, '-vf', filters.join(','), '-frames:v', '1', '-threads', '1', image]);
      assets.push({ path: path.join(workDir, image), role: 'thumbnail_still', license: 'studio-generated' });
    }
  }

  await fs.writeFile(path.join(workDir, 'audio-list.txt'), audioFiles.map((file) => `file '${file}'`).join('\n') + '\n');
  await ffmpeg(['-f', 'concat', '-safe', '1', '-i', 'audio-list.txt', '-c:a', 'pcm_s16le', 'narration.wav']);
  await fs.writeFile(path.join(workDir, 'captions.srt'), subtitles.join('\n'));
  assets.push(
    { path: path.join(workDir, 'narration.wav'), role: 'narration', license: 'studio-generated' },
    { path: path.join(workDir, 'captions.srt'), role: 'caption_track', license: 'studio-generated' }
  );
  return { assets, sceneDurations };
}
