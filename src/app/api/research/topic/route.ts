import { createHash, randomUUID } from 'node:crypto';
import { TOPICS } from '@/autonomy/topic-guide';
import { productionRedis } from '@/autonomy/production-state';
import { config } from '@/lib/config';
import { readConnectionInput } from '@/lib/connection-input';
import { ConnectionError, firecrawlCredential, isOwnerMutation } from '@/lib/firecrawl-connection';
import { canonicalSource, createFirecrawlResearch } from '@/lib/firecrawl-research';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const namespace = 'faceless:research:manual:v2:';
const day = 86_400;
const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const codes = { invalid: 400, origin: 403, busy: 409, missing: 409, limited: 429, provider: 502, unavailable: 503 };
function fail(error: keyof typeof codes) {
  return Response.json({ ok: false, error }, { status: codes[error], headers });
}

// The lock also covers deliberate cache refreshes. An older request must
// never replace a newer result or release another request's lock.
const store = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
return 1`;
const release = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

function publicHits(rows: unknown) {
  if (!Array.isArray(rows)) throw new Error('Invalid search results');
  return rows.flatMap(row => {
    if (typeof row?.url !== 'string' || row.url.length > 4096 || typeof row.title !== 'string') return [];
    const source = canonicalSource(row.url);
    const title = row.title.trim().slice(0, 220);
    return source && title ? [{ ...source, title }] : [];
  });
}

export async function POST(request: Request) {
  let redis: ReturnType<typeof productionRedis> | undefined;
  let lock = '';
  const lease = randomUUID();
  try {
    if (!isOwnerMutation(request) || new URL(request.url).search) return fail('origin');
    const input = await readConnectionInput(request);
    if (!input || Object.keys(input).some(name => !['id', 'query', 'window', 'refresh'].includes(name)) ||
        Object.hasOwn(input, 'id') === Object.hasOwn(input, 'query')) return fail('invalid');
    const window = input.window === undefined ? 'all' : input.window;
    if (window !== 'all' && window !== 'year' && window !== 'month' && window !== 'week') return fail('invalid');
    if (input.refresh !== undefined && typeof input.refresh !== 'boolean') return fail('invalid');

    let query: string;
    if (Object.hasOwn(input, 'id')) {
      if (typeof input.id !== 'string') return fail('invalid');
      const topic = TOPICS.find(item => item.id === input.id);
      if (!topic) return fail('invalid');
      query = topic.query;
    } else {
      if (typeof input.query !== 'string' || input.query.length > 300 ||
          /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(input.query)) return fail('invalid');
      query = input.query.normalize('NFC').trim().replace(/\s+/g, ' ');
      if (!query || query.length > 300) return fail('invalid');
    }
    if (!config.redisUrl) return fail('unavailable');

    const region = config.production.region;
    const address = namespace + createHash('sha256').update(JSON.stringify([region, input.id ?? null, query, window])).digest('hex');
    redis = productionRedis(config.redisUrl);
    await redis.connect();
    // Check the cache under the lease to close the gap between a miss and a
    // concurrent writer's commit. The provider timeout is 50 seconds.
    if (await redis.set(address + ':lock', lease, { NX: true, EX: 120 }) !== 'OK') return fail('busy');
    lock = address + ':lock';
    const saved = input.refresh === true ? null : await redis.get(address);
    if (saved !== null) {
      return Response.json({ ok: true, hits: publicHits(JSON.parse(saved)), cached: true }, { headers });
    }

    const search = createFirecrawlResearch(await firecrawlCredential());
    if (await redis.get(lock) !== lease) return fail('busy');
    let hits;
    try {
      hits = publicHits(await search(query, { region, window }));
    } catch (error) {
      return fail(error instanceof Error && error.message === 'Firecrawl search returned HTTP 429' ? 'limited' : 'provider');
    }
    const written = await redis.eval(store, {
      keys: [lock, address], arguments: [lease, JSON.stringify(hits), String(day)]
    });
    if (written !== 1) return fail('busy');
    return Response.json({ ok: true, hits, cached: false }, { headers });
  } catch (error) {
    if (error instanceof ConnectionError) {
      if (error.code === 'missing') return fail('missing');
      if (error.code === 'limited') return fail('busy');
      if (error.code === 'provider') return fail('provider');
    }
    return fail('unavailable');
  } finally {
    if (redis?.isOpen) {
      if (lock) await redis.eval(release, { keys: [lock], arguments: [lease] }).catch(() => {});
      await redis.quit().catch(() => {});
    }
  }
}
