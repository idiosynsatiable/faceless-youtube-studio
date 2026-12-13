import { describe, it, expect } from 'vitest';
import { sceneCoverage } from '../src/autonomy/coverage';
import { draftEpisode, type Candidate } from '../src/autonomy/editorial';

const sources = ['a.org','b.org','c.org','extra.org'].map((publisher,i) => ({
  publisher, url:'https://' + publisher, title: publisher, id: 'P' + i
}));
const claims = [0,0,1,2,3].map((n,i) => ({ id: 'C'+i, sourceId:'P'+n, excerpt:'verified passage '+i, claim:'claim '+i }));
const evidence = { sources, claims };
const rows = (...ids:string[]) => ids.map(id => ({claimIds:[id]}));

describe('final scene credits', () => {
  it('excludes unused material from notes and credits', () => {
    const cut = sceneCoverage(rows('C0','C1','C2'),evidence,2)!;
    expect(cut.summary).toMatchObject({claimCount:3,publisherCount:2});
    expect(cut.evidence.sources).toEqual(sources.slice(0,2));
    expect(cut.evidence.claims).toEqual(claims.slice(0,3));
  });
  it('requires the configured number of domains in the actual scenes', () => {
    expect(sceneCoverage(rows('C0','C1','C2'),evidence,3)).toBeUndefined();
    expect(sceneCoverage(rows('C0','C2','C3'),evidence,3)?.summary.publisherCount).toBe(3);
  });
  it('rejects missing, repeated or unknown support', () => {
    for(const ids of [['C0','C2','C2'],['C0','C2','X']])
      expect(sceneCoverage(rows(...ids),evidence,2)).toBeUndefined();
    expect(sceneCoverage([...rows('C1','C2','C3'),{claimIds:[]}], evidence,2)).toBeUndefined();
  });
  it('rejects extra pages on the same domain', () => {
    expect(sceneCoverage(rows('C0','C1','C2'),{claims,sources:sources.map(s=>({...s,publisher:'same.org'}))},2)).toBeUndefined();
  });
  it('allows one repair before the independent review and never reviews unused evidence', async () => {
    let calls=0;
    const output=await draftEpisode(async prompt=>{
      calls++;
      if (prompt.startsWith('Independently')) {
        expect(prompt).not.toContain('verified passage 4');
        return {sections:['title','description','thumbnail','scene-1','scene-2','scene-3'].map(section=>({section,supported:true,issues:[]})),audienceSafe:true,originalVisuals:true};
      }
      return {title:'The science of light',description:'Why a prism changes what you see.',thumbnailText:'Split light',shorts:[1],
        scenes:rows('C0','C1',calls===1?'C1':'C2').map((row,i)=>({...row,heading:'Light '+i,visual:'A luminous laboratory prism',motion:'still',narration:'A beam enters the prism. '.repeat(9)}))};
    },{lane:'family',audience:'uncertain'} as Candidate,evidence,4,2);
    expect(calls).toBe(3);
    expect(output?.coverage.summary.claimCount).toBe(3);
    expect(output?.editorial.revised).toBe(true);
  });
});
