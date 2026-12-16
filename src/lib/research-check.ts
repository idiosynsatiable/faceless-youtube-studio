// Opt-in production check. A short-lived operator deadline arms exactly one
// discovery request across restarts and replicas. No scrape or generation.
import { productionRedis } from '@/autonomy/production-state';
import { config } from './config';
import { checkFirecrawl, firecrawlCredential } from './firecrawl-connection';
import { createFirecrawlResearch, researchPublisher } from './firecrawl-research';

const PREFIX = 'faceless:integrations:firecrawl:search-check:v1';
export async function checkResearchOnce() {
  const value = process.env.STUDIO_RESEARCH_CHECK_UNTIL ?? '';
  if (!/^\d{13}$/.test(value) || !config.redisUrl) return;
  const until = Number(value);
  const remaining = until - Date.now();
  if (remaining <= 0 || remaining > 20 * 60_000) return;
  const redis = productionRedis(config.redisUrl);
  try {
    await redis.connect();
    if (await redis.set(PREFIX + ':' + value, 'started', { NX: true, EX: 3600 }) !== 'OK') return;
    const balance = await checkFirecrawl();
    if ((balance.remainingCredits ?? 0) < 20) {
      console.info('[studio-check] Firecrawl search skipped for credit reserve');
      return;
    }
    const search = createFirecrawlResearch(await firecrawlCredential());
    if (Date.now() >= until) return;
    const hits = await search('NASA space science discoveries', { region: 'US' });
    const publishers = new Set(hits.filter(hit => researchPublisher(hit.publisher)).map(hit => hit.publisher)).size;
    const result = { checkedAt: new Date().toISOString(), results: hits.length, publishers };
    console.info('[studio-check] Firecrawl search results=' + result.results + ' publishers=' + publishers);
    await redis.set(PREFIX, JSON.stringify(result), { EX: 86400 });
    await checkFirecrawl().catch(() => undefined);
  } catch (err) {
    const http = err instanceof Error && /^Firecrawl search returned HTTP \d{3}$/.test(err.message) ? err.message : 'Firecrawl search check unavailable';
    console.info('[studio-check] ' + http);
  } finally {
    if (redis.isOpen) await redis.quit().catch(() => {});
  }
}

export async function lastResearchCheck(): Promise<{checkedAt: string; results: number; publishers: number} | null> {
  if (!config.redisUrl) return null;
  const redis = productionRedis(config.redisUrl);
  try {
    await redis.connect();
    const saved = await redis.get(PREFIX);
    if (!saved) return null;
    const {checkedAt, results, publishers} = JSON.parse(saved);
    if (!Number.isFinite(Date.parse(checkedAt)) || !Number.isSafeInteger(results) || !Number.isSafeInteger(publishers)) return null;
    return { checkedAt, results, publishers };
  } catch { return null; }
  finally { if (redis.isOpen) await redis.quit().catch(() => {}); }
}
