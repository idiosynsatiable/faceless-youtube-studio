import { describe, expect, it } from 'vitest';
import { ASSET_MAX_BYTES, inferRole, orderedFilename, studioPlan } from '@/lib/studio-plan';
import { safeFilename } from '@/lib/security';

const asset = (name: string, size = 20) => ({ name, size });

describe('Studio scene planning', () => {
  it('matches narration boundaries and the worker asset cycle', () => {
    const script = Array.from({ length: 59 }, (_, i) => 'word-' + i).join(' ');
    const plan = studioPlan(script, 8, [asset('z.jpg'), asset('music.mp3'), asset('A.mov')]);
    expect(plan.scenes.map(scene => scene.asset)).toEqual(['z.jpg', 'A.mov', 'z.jpg']);
    expect(plan.scenes.map(scene => scene.line).join(' ')).toBe(script);
    expect(plan.scenes[1].line.startsWith('word-19 ')).toBe(true);
    expect(plan.issues).toEqual([]);
  });

  it('cuts on nearby sentence endings without skipping words', () => {
    const first = 'The sky is changing from a pale pink to a rich blue.';
    const rest = 'As the morning progresses, the clouds drift inland and cast long shadows over the early traffic below.';
    expect(studioPlan(first + ' ' + rest, 8, []).scenes.map(scene => scene.line)).toEqual([first, rest]);
  });

  it('preserves the selected order, roles and file extensions across normalization', () => {
    const files = ['Z.MOV', 'z.mov', 'score.mp3', 'a'.repeat(130) + '.webp', 'foo.vtt', 'bar.wav'];
    const names = files.map(orderedFilename).map(name => safeFilename(name));
    expect(new Set(names).size).toBe(files.length);
    expect([...names].sort().map(inferRole)).toEqual(files.map(inferRole));
  });

  it('flags excess, conflicting, oversized, empty and unsupported media before upload', () => {
    const plan = studioPlan('Very short voiceover.', 8, [
      asset('a.png'), asset('b.png'), asset('voice.wav'), asset('track.srt'), asset('sound.mp3', 0),
      asset('zip.zip'), asset('clip.mov', ASSET_MAX_BYTES + 1)
    ]);
    expect(plan.issues).toHaveLength(6);
    expect(studioPlan('', 2, [asset('a.wav'), asset('b.wav')]).issues).toHaveLength(1);
    expect(studioPlan('', 2, [asset('one.mov', ASSET_MAX_BYTES), asset('a.wav')]).issues).toEqual([]);
  });
});
