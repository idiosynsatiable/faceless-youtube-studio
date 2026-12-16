import { expect, it } from 'vitest';
import { createFirecrawlResearch, type SearchWindow } from '@/lib/firecrawl-research';
import { TOPICS, discoveryPlan, focusFor, READING, FRONTIERS } from '@/autonomy/topic-guide';

it('rotates through the entire catalog without repeats and gives gold every tenth search', () => {
  expect(TOPICS.length).toBe(50);
  expect(new Set(TOPICS.map(t=>t.group)).size).toBe(10);
  const ids = new Set(TOPICS.map(t=>t.id));
  expect(ids.size).toEqual(TOPICS.length);
  const cycle = TOPICS.map((_, i) => focusFor(i));
  expect(new Set(cycle.map(t=>t.id))).toEqual(ids);
  expect(cycle.filter(t=>t.id.startsWith('gold-'))).toHaveLength(5);
  expect(focusFor(0).id).toBe('gold-alabama');
  for (let i=0; i<50; i++) {
    expect(cycle[i].id.startsWith('gold-')).toBe(i % 10 === 0);
    expect(focusFor(i+50)).toEqual(cycle[i]);
    expect(cycle[i].query.length).toBeLessThanOrEqual(300);
    expect(cycle[i].pitch.endsWith('?')).toBe(true);
  }
  for (const id of Object.keys(READING)) expect(ids.has(id)).toBe(true);
  expect(focusFor(NaN)).toEqual(focusFor(0));
});

it('keeps owner additions and explores other fields without repeating the same lead', () => {
  const plans = FRONTIERS.map((_, i) => discoveryPlan(i,'acoustic levitation'));
  expect(new Set(plans.map(p=>p.outside)).size).toBe(FRONTIERS.length);
  for (const p of plans) {
    expect(p.profile).toContain(p.focus.pitch);
    expect(p.profile).toContain('acoustic levitation');
    expect(p.profile).toContain(p.focus.approach);
  }
});

it('finds historic evidence and sends a date filter only for an explicit time window', async () => {
  const requests: Array<Record<string,unknown>> = [];
  const search = createFirecrawlResearch('fixture', async (_url, options) => {
    requests.push(JSON.parse(String(options?.body)));
    return Response.json({success:true,data:{web:[{
      url:'https://pubs.usgs.gov/pp/0610/report.pdf',date:'1968-01-01',title:'Gold districts',markdown:'Text '.repeat(40)
    }]}});
  });
  const query = focusFor(0).query;
  for (const window of [undefined,'all','week','month','year'] as Array<SearchWindow | undefined>) {
    const results = await search(query,{region:'US',window});
    if (!window || window==='all') expect(results[0].date).toBe('1968-01-01');
  }
  await search(query,{region:'US',evidence:true});
  expect(requests.map(r=>r.tbs)).toEqual([undefined,undefined,'qdr:w','qdr:m','qdr:y',undefined]);
  expect(requests[0]).not.toHaveProperty('scrapeOptions');
  expect(requests[5]).toHaveProperty('scrapeOptions');
});
