import { describe, expect, it } from 'vitest';
import { portraitAss, wrapCaption, safeZone, PORTRAIT_FILTER } from '@/worker/safe-zone';
describe('portrait caption gate', () => {
  it('uses explicit canvas dimensions and two-line caption groups', () => {
    const ass=portraitAss('1\n00:00:00,000 --> 00:00:04,000\nOne of four symbols at random.\n');
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('PlayResY: 1920');
    expect(ass).toContain('Dialogue:');
    expect(wrapCaption('One of four symbols at random.').every(s => s.length<=14)).toBe(true);
  });
  it('blocks malformed, blank, unsafe formatting, overlong and dense cues', () => {
    for(const text of ['','1\n00:00:02,000 --> 00:00:01,000\nx','1\n00:00:00,000 --> 00:00:02,000\n{bad}','1\n00:00:00,000 --> 00:00:02,000\nsupercalifragilistic','1\n00:00:00,000 --> 00:00:00,100\nfast'])
      expect(()=>portraitAss(text)).toThrow();
  });
  it('contains visual art entirely within each profile and above captions', () => {
    for(const p of ['shorts','tiktok','reels'] as const){
      const b=safeZone(p);
      expect(64).toBeGreaterThanOrEqual(b.x);
      expect(864).toBeLessThanOrEqual(b.right);
      expect(1090).toBeLessThan(b.bottom);
    }
    expect(PORTRAIT_FILTER).toContain('force_original_aspect_ratio=decrease');
  });
});
