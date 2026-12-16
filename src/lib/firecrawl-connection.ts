// Server only. The web process and the render worker share the persistent Redis
// instance. Only the encrypted envelope is ever sent to Redis, never a raw key.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { productionRedis } from '@/autonomy/production-state';
import { config } from './config';
import { decryptSecret, encryptSecret } from './crypto-vault';
import { refreshFirecrawl, type OAuthGrant } from './firecrawl-oauth';

const STORE = 'faceless:integrations:firecrawl:v1';
const LOCK = STORE + ':lock';
type Grant = OAuthGrant | { kind: 'key'; accessToken: string };
type Balance = { remainingCredits: number | null; planCredits: number | null; checkedAt: string | null };
type RecordData = { grant: Grant; balance: Balance };
type PublicStatus = Balance & { kind: Grant['kind'] | 'none' | 'unavailable' | 'environment' };
const empty: Balance = { remainingCredits: null, planCredits: null, checkedAt: null };
type Client = ReturnType<typeof productionRedis>;
export type Problem = 'invalid_key' | 'forbidden' | 'provider' | 'limited' | 'environment' | 'unavailable' | 'missing';
export class ConnectionError extends Error {
  readonly code: Problem;
  constructor(code: Problem) {
    super(code);
    this.code = code;
  }
}

export function isOwnerRequest(request: Request) {
  const password = process.env.STUDIO_ACCESS_PASSWORD;
  const header = request.headers.get('authorization');
  if (!password || password.length < 16 || !header?.startsWith('Basic ')) return false;
  const supplied = createHash('sha256').update(Buffer.from(header.slice(6), 'base64')).digest();
  const expected = createHash('sha256').update('owner:' + password).digest();
  return timingSafeEqual(supplied, expected);
}

export function isOwnerMutation(request: Request) {
  let target: URL;
  try { target = new URL(config.appUrl); } catch { return false; }
  if (target.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(target.hostname)) return false;
  return request.method === 'POST' && isOwnerRequest(request)
    && request.headers.get('origin') === target.origin
    && (request.headers.get('sec-fetch-site') ?? 'same-origin') === 'same-origin';
}

function vaultKey() {
  if (config.jwtSecret.trim().length < 16 || config.jwtSecret === 'change_me_with_secure_local_secret') {
    throw new ConnectionError('unavailable');
  }
  return createHmac('sha256', config.jwtSecret).update(STORE).digest('hex');
}

async function read(client: Client): Promise<RecordData | null> {
  const value = await client.get(STORE);
  if (!value) return null;
  const data: RecordData = JSON.parse(decryptSecret(JSON.parse(value), vaultKey()));
  if (!['oauth', 'key'].includes(data.grant.kind) || !data.grant.accessToken || !data.balance) {
    throw new ConnectionError('unavailable');
  }
  return data;
}

// A refresh token can be exchanged only once. Compare the lease on every
// mutation too, so a late response never overwrites a newer owner action.
const commit = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[2])
else redis.call('SET', KEYS[2], ARGV[2]) end
return 1`;
const release = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
type Write = (item: RecordData | null) => Promise<void>;
async function exclusive<T>(fn: (client: Client, save: Write) => Promise<T>): Promise<T> {
  if (config.production.firecrawlKey) throw new ConnectionError('environment');
  if (!config.redisUrl) throw new ConnectionError('unavailable');
  const client = productionRedis(config.redisUrl);
  const lease = randomUUID();
  let acquired = false;
  try {
    const secret = vaultKey();
    await client.connect();
    acquired = await client.set(LOCK, lease, { NX: true, PX: 60_000 }) === 'OK';
    if (!acquired) throw new ConnectionError('limited');
    const save: Write = async item => {
      const envelope = item ? JSON.stringify(encryptSecret(JSON.stringify(item), secret)) : '';
      if (await client.eval(commit, { keys: [LOCK, STORE], arguments: [lease, envelope] }) !== 1) {
        throw new ConnectionError('unavailable');
      }
    };
    return await fn(client, save);
  } catch (e) {
    if (e instanceof ConnectionError) throw e;
    throw new ConnectionError('unavailable');
  } finally {
    if (acquired && client.isOpen) await client.eval(release, { keys: [LOCK], arguments: [lease] }).catch(() => {});
    if (client.isOpen) await client.quit().catch(() => {});
  }
}

async function usage(accessToken: string): Promise<Balance> {
  try {
    const response = await fetch('https://api.firecrawl.dev/v2/team/credit-usage', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000)
    });
    if (response.status === 401) throw new ConnectionError('invalid_key');
    if (response.status === 403) throw new ConnectionError('forbidden');
    if (response.status === 429) throw new ConnectionError('limited');
    if (response.status !== 200) throw new ConnectionError('provider');
    const body = await response.json();
    const data = body?.data;
    if (body?.success !== true || !Number.isFinite(data?.remainingCredits)) throw new ConnectionError('provider');
    return {
      remainingCredits: data.remainingCredits, planCredits: Number.isFinite(data.planCredits) ? data.planCredits : null,
      checkedAt: new Date().toISOString()
    };
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    throw new ConnectionError('provider');
  }
}

export async function firecrawlStatus(): Promise<PublicStatus> {
  if (config.production.firecrawlKey) return { kind: 'environment', ...empty };
  if (!config.redisUrl) return { kind: 'unavailable', ...empty };
  const client = productionRedis(config.redisUrl);
  try {
    vaultKey();
    await client.connect();
    const saved = await read(client);
    return saved ? { kind: saved.grant.kind, ...saved.balance } : { kind: 'none', ...empty };
  } catch {
    return { kind: 'unavailable', ...empty };
  } finally {
    if (client.isOpen) await client.quit().catch(() => {});
  }
}

async function connect(grant: Grant): Promise<PublicStatus> {
  return exclusive(async (_, save) => {
    const balance = await usage(grant.accessToken);
    await save({ grant, balance });
    return { kind: grant.kind, ...balance };
  });
}

export async function connectOAuth(grant: OAuthGrant) {
  return connect(grant);
}

export async function connectKey(value: string) {
  const key = value.trim();
  if (!/^fc-[A-Za-z0-9._~-]{8,512}$/.test(key)) throw new ConnectionError('invalid_key');
  return connect({ kind: 'key', accessToken: key });
}

async function current(client: Client, save: Write): Promise<RecordData> {
  const data = await read(client);
  if (!data) throw new ConnectionError('missing');
  if (data.grant.kind === 'oauth' && data.grant.expiresAt <= Date.now() + 5 * 60_000) {
    try { data.grant = await refreshFirecrawl(data.grant); }
    catch { throw new ConnectionError('provider'); }
    // Persist the rotated token before any optional usage request.
    await save(data);
  }
  return data;
}

export async function checkFirecrawl(): Promise<PublicStatus> {
  if (config.production.firecrawlKey) return { kind: 'environment', ...await usage(config.production.firecrawlKey) };
  return exclusive(async (client, save) => {
    const data = await current(client, save);
    data.balance = await usage(data.grant.accessToken);
    await save(data);
    return { kind: data.grant.kind, ...data.balance };
  });
}

export async function disconnectFirecrawl(): Promise<PublicStatus> {
  return exclusive(async (_, save) => {
    await save(null);
    return { kind: 'none', ...empty };
  });
}

export async function firecrawlCredential(): Promise<string> {
  if (config.production.firecrawlKey) return config.production.firecrawlKey;
  return exclusive(async (client, save) => (await current(client, save)).grant.accessToken);
}
