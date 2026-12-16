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
type RecordData = { grant: Grant; balance: Balance; pairedBy?: string };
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
// This branch may only insert a new encrypted connection. Spend its approval
// atomically with the write and keep the receipt even after an owner disconnects.
const insertOnce = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if redis.call('EXISTS', KEYS[2], KEYS[3]) > 0 then return 0 end
if KEYS[4] and redis.call('GET', KEYS[4]) ~= ARGV[4] then return 0 end
local now = redis.call('TIME')
if tonumber(now[1])*1000+math.floor(tonumber(now[2])/1000) >= tonumber(ARGV[3]) then return 0 end
redis.call('SET', KEYS[3], 'used', 'PXAT', ARGV[3])
redis.call('SET', KEYS[2], ARGV[2])
if KEYS[4] then redis.call('SET', KEYS[4], 'saved', 'EX', 86400) end
return 1`;
type Pair = { marker: string; expires: number; held?: { address: string; blob: string } };
type Write = (item: RecordData | null, pair?: Pair) => Promise<void>;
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
    const save: Write = async (item, pair) => {
      const envelope = item ? JSON.stringify(encryptSecret(JSON.stringify(item), secret)) : '';
      if (pair) {
        if (!item || !envelope || Date.now() >= pair.expires ||
            await client.eval(insertOnce, {
              keys: [LOCK, STORE, pair.marker, ...(pair.held ? [pair.held.address] : [])],
              arguments: [lease, envelope, String(pair.expires), ...(pair.held ? [pair.held.blob] : [])]
            }) !== 1) throw new ConnectionError('missing');
        return;
      }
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

export async function hasFirecrawlConnection(client: Client) {
  return !!config.production.firecrawlKey || (await client.exists(STORE)) > 0;
}

export function validateKey(value: string) {
  const key = value.trim();
  if (!/^fc-[A-Za-z0-9._~-]{8,512}$/.test(key)) throw new ConnectionError('invalid_key');
  return key;
}

export async function connectKey(value: string) {
  return connect({ kind: 'key', accessToken: validateKey(value) });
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

// The operator approves only the phone's short public fingerprint and an
// absolute deadline via the authenticated deployment control plane. The raw
// device nonce never goes in a URL, configuration, application log or response.
function approval() {
  const match = /^([a-f0-9]{16}):([0-9]{13})$/.exec(process.env.FIRECRAWL_PAIR_APPROVAL ?? '');
  if (!match || !process.env.STUDIO_ACCESS_PASSWORD || process.env.STUDIO_ACCESS_PASSWORD.length < 16) return null;
  const expires = Number(match[2]);
  const now = Date.now();
  if (expires <= now || expires - now > 30 * 60_000) return null;
  const fingerprint = Buffer.from(match[1], 'hex');
  const marker = STORE + ':pair:' + createHash('sha256').update(match[0]).digest('hex');
  return { fingerprint, expires, marker };
}

type PairResult = { ready: true } | { saved: true } | { closed: true }
  | Pick<Balance, 'remainingCredits' | 'planCredits'> | null;

export async function pairFirecrawl(device: string, supplied?: string): Promise<PairResult> {
  const pair = approval();
  if (!pair || !/^[a-f0-9]{64}$/.test(device)) return null;
  const hash = createHash('sha256').update(Buffer.from(device, 'hex')).digest();
  if (!timingSafeEqual(pair.fingerprint, hash.subarray(0, 8))) return null;
  // Nothing contacts Redis or Firecrawl until the device proof matches.
  return exclusive<PairResult>(async (client, save) => {
    const stored = await read(client);
    const used = await client.get(pair.marker);
    if (used && stored?.pairedBy === hash.toString('hex')) return { saved: true };
    if (used || stored) return { closed: true };
    if (supplied === undefined) return { ready: true };
    const key = validateKey(supplied);
    const balance = await usage(key);
    const again = approval();
    if (!again || again.marker !== pair.marker) return null;
    await save({ grant: { kind: 'key', accessToken: key }, balance, pairedBy: hash.toString('hex') }, pair);
    console.info('[studio-check] Firecrawl phone pairing verified and stored');
    return { remainingCredits: balance.remainingCredits, planCredits: balance.planCredits };
  });
}

// An approval for a receipt is distinct from the older live-tab challenge.
// Neither the public receipt ID nor a status cookie can authorize a connection.
export function approvedReceipt() {
  const match = /^pending:([a-f0-9]{24}):([0-9]{13})$/.exec(process.env.FIRECRAWL_PAIR_APPROVAL ?? '');
  if (!match || (process.env.STUDIO_ACCESS_PASSWORD?.length ?? 0) < 16) return null;
  const expires = Number(match[2]);
  const now = Date.now();
  if (expires <= now || expires - now > 30 * 60_000) return null;
  return { id: match[1], expires, marker: STORE + ':consumed:' + match[1] };
}

export async function activateReceipt(input: {
  id: string; expiresAt: number; key: string; address: string; blob: string;
}) {
  return exclusive(async (client, save) => {
    const pair = approvedReceipt();
    if (!pair || pair.id !== input.id || input.expiresAt <= Date.now() ||
        await client.get(input.address) !== input.blob) throw new ConnectionError('missing');
    if (await client.exists(STORE) || await client.exists(pair.marker)) throw new ConnectionError('environment');
    const key = validateKey(input.key);
    const balance = await usage(key);
    const again = approvedReceipt();
    if (!again || again.id !== pair.id || again.expires !== pair.expires) throw new ConnectionError('missing');
    await save({ grant: {kind: 'key', accessToken: key}, balance, pairedBy: 'receipt:' + pair.id }, {
      marker: pair.marker, expires: Math.min(pair.expires, input.expiresAt),
      held: {address: input.address, blob: input.blob}
    });
  });
}
