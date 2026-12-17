import { vi, afterEach, expect, it } from 'vitest';
import { checkResearchOnce, lastResearchCheck } from '@/lib/research-check';

const { records, credits, search } = vi.hoisted(() => ({
  records: new Map<string,string>(), credits: vi.fn(), search: vi.fn()
}));
vi.mock('@/lib/config', () => ({ config: { redisUrl: 'redis://localhost' } }));
vi.mock('@/lib/firecrawl-connection', () => ({checkFirecrawl: credits, firecrawlCredential: async () => 'test'}));
vi.mock('@/lib/firecrawl-research', () => ({createFirecrawlResearch: () => search, researchPublisher: (domain: string) => domain !== 'youtube.com'}));
vi.mock('@/autonomy/production-state', () => ({productionRedis: () => ({
  connect: async () => {}, quit: async () => {}, isOpen: true,
  set: async (key: string, data: string, opts: { NX?: boolean }) => {
    if (opts.NX && records.has(key)) return null;
    records.set(key, data);
    return 'OK';
  }, get: async (key:string) => records.get(key)
})}));
afterEach(() => { vi.unstubAllEnvs(); records.clear(); vi.clearAllMocks(); });

it('requires a live short deadline and a credit reserve', async () => {
  for (const t of ['', 'bad', String(Date.now()-100), String(Date.now()+3_600_000)]) {
    vi.stubEnv('STUDIO_RESEARCH_CHECK_UNTIL', t);
    await checkResearchOnce();
  }
  expect(credits).not.toHaveBeenCalled();
  credits.mockResolvedValue({remainingCredits: 5});
  vi.stubEnv('STUDIO_RESEARCH_CHECK_UNTIL', String(Date.now()+600_000));
  await checkResearchOnce();
  expect(search).not.toHaveBeenCalled();
});

it('sends one discovery across racing restarts and keeps only counts and time', async () => {
  credits.mockResolvedValue({remainingCredits: 100});
  search.mockResolvedValue([{publisher:'nasa.gov'}, {publisher:'nasa.gov'}, {publisher:'youtube.com'}]);
  vi.stubEnv('STUDIO_RESEARCH_CHECK_UNTIL', String(Date.now()+600_000));
  await Promise.all([checkResearchOnce(),checkResearchOnce()]);
  await checkResearchOnce();
  expect(search).toHaveBeenCalledTimes(1);
  expect(search).toHaveBeenCalledWith(expect.any(String), {region:'US'});
  expect(await lastResearchCheck()).toEqual({ results:3, publishers:1, checkedAt: expect.any(String) });
});
