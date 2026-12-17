// The browser and FFmpeg worker must agree on order, roles and scene boundaries.
export const ASSET_MAX_BYTES = 100 * 1024 * 1024;

export function inferRole(filename: string) {
  const lower = filename.toLowerCase();
  if (/\.(mp4|mov|webm|mkv)$/.test(lower)) return 'broll';
  if (/\.(jpg|jpeg|png|webp)$/.test(lower)) return 'thumbnail_still';
  if (/\.(srt|vtt)$/.test(lower)) return 'caption_track';
  if (/\.(mp3|wav|m4a|aac|flac)$/.test(lower)) {
    return /(music|score|bed)/.test(lower) ? 'music' : 'narration';
  }
}

export function orderedFilename(filename: string, index: number) {
  // Keep names short and distinct even after the server normalizes them.
  const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  return String(index + 1).padStart(6, '0') + '-' + inferRole(filename) + ext;
}

export function scriptSceneCount(wordCount: number, limit: number) {
  return Math.min(limit, Math.max(1, Math.ceil(wordCount / 28)), 16);
}

// Prefer whole sentences near each nominal cut. Every word belongs to one scene.
export function splitNarration(words: string[], limit: number) {
  if (!words.length) return [];
  const count = scriptSceneCount(words.length, limit);
  const segments: string[][] = [];
  let start = 0;
  for (let i = 1; i < count; i++) {
    const target = Math.floor(i * words.length / count);
    const radius = Math.min(9, Math.floor(words.length / count / 3));
    let end = target;
    for (let distance = 0; distance <= radius; distance++) {
      const cut = [target - distance, target + distance].find(pos => /[.!?]["’”)]?$/.test(words[pos - 1]));
      if (cut !== undefined) { end = cut; break; }
    }
    segments.push(words.slice(start, end));
    start = end;
  }
  segments.push(words.slice(start));
  return segments;
}

export function studioPlan(script: string, limit: number, files: { name: string; size: number }[]) {
  const words = script.trim().split(/\s+/).filter(Boolean);
  const segments = splitNarration(words, limit);
  const count = words.length ? segments.length : Math.min(40, limit);
  const visuals = files.filter(file => ['broll', 'thumbnail_still'].includes(inferRole(file.name) ?? ''));
  const scenes = Array.from({ length: count }, (_, i) => ({
    asset: visuals.length ? visuals[i % visuals.length].name : undefined,
    line: segments[i]?.join(' ') ?? ''
  }));
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const role = inferRole(file.name);
    if (!role) issues.push('Unsupported file type: ' + file.name);
    else if (!file.size || file.size > ASSET_MAX_BYTES) issues.push('Choose a nonempty file up to 100 MB in place of ' + file.name);
    else if (role !== 'broll' && role !== 'thumbnail_still') {
      const label = role === 'caption_track' ? 'caption' : role;
      if (words.length && role !== 'music') issues.push('The script supplies narration and captions. Remove ' + file.name + ' or clear the script.');
      else if (seen.has(role)) issues.push('Choose a single ' + label + ' track.');
      seen.add(role);
    }
  }
  if (visuals.length > scenes.length) issues.push('Only ' + scenes.length + ' scenes are available. Remove extra visuals or add more scenes.');
  return { scenes, issues, wordCount: words.length, visualCount: visuals.length };
}
