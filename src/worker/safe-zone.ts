// Local-only layout policy. Coordinates are conservative product estimates,
// not guarantees about any platform's evolving UI.
export const SAFE_ZONES = {
  shorts: { x: 64, y: 120, right: 884, bottom: 1280 },
  tiktok: { x: 64, y: 150, right: 864, bottom: 1280 },
  reels: { x: 64, y: 150, right: 864, bottom: 1240 },
} as const;
export function safeZone(platform: keyof typeof SAFE_ZONES) { return SAFE_ZONES[platform]; }

// The source picture is contained above the caption band. No crop of source
// text, and no second scaling after text is rendered.
export const PORTRAIT_FILTER = 'scale=800:940:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1080:1920:64+(800-iw)/2:150+(940-ih)/2:color=0x080f18,setsar=1';

function seconds(s: string): number {
  const m = /^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(s);
  if (!m || Number(m[2])>=60 || Number(m[3])>=60) throw Error('Invalid caption timestamp');
  return Number(m[1])*3600+Number(m[2])*60+Number(m[3])+Number(m[4])/1000;
}
function clock(t: number): string {
  const cs=Math.round(t*100);
  return `${Math.floor(cs/360000)}:${String(Math.floor(cs/6000)%60).padStart(2,'0')}:${String(Math.floor(cs/100)%60).padStart(2,'0')}.${String(cs%100).padStart(2,'0')}`;
}
export function wrapCaption(text: string): string[] {
  // DejaVu Sans 48px; 14 printable ASCII glyphs per line conservatively
  // fit inside 800 pixels even at full em advance plus outline.
  if (!/^[\x20-\x7e\s]+$/.test(text) || /[{}\\<>]/.test(text)) throw Error('Unsupported caption markup or glyph; review required');
  const lines: string[]=[];
  let line='';
  for (const word of text.trim().split(/\s+/)) {
    if (word.length>14) throw Error('Caption word too wide; review required');
    if (line && line.length+word.length+1>14) {lines.push(line);line=word;}
    else line+=(line?' ':'')+word;
  }
  if (line) lines.push(line);
  return lines;
}
export function portraitAss(srt: string): string {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Safe,DejaVu Sans,48,&H00FFFFFF,&H00FFFFFF,&H00080F18,&H00080F18,-1,0,0,0,100,100,0,0,3,4,0,2,64,216,704,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  let previous=0; const events:string[]=[];
  for (const block of srt.replace(/^\uFEFF/,'').trim().split(/\r?\n\s*\r?\n/)) {
    const rows=block.split(/\r?\n/);
    if (!/^\d+$/.test(rows[0])) throw Error('Expected numbered SRT cues');
    const times=rows[1]?.split(' --> ');
    if (times?.length!==2) throw Error('Expected SRT cue timestamps');
    const a=seconds(times[0]), b=seconds(times[1]);
    if (a<previous || b<=a) throw Error('Overlapping or invalid captions');
    previous=b;
    const body=rows.slice(2).join(' ').trim();
    if (!body) continue;
    const lines=wrapCaption(body);
    const count=Math.ceil(lines.length/2);
    if ((b-a)/count<0.6) throw Error('Caption too dense; review timing before export');
    for (let i=0;i<count;i++) {
      const lo=a+(b-a)*i/count, hi=a+(b-a)*(i+1)/count;
      events.push(`Dialogue: 0,${clock(lo)},${clock(hi)},Safe,,0,0,0,,${lines.slice(2*i,2*i+2).join('\\N')}`);
    }
  }
  if (!events.length) throw Error('No captions for portrait export; review required');
  return header+events.join('\n')+'\n';
}
