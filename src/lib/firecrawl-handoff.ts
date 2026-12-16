import { createHmac, randomBytes } from 'node:crypto';
import { productionRedis } from '@/autonomy/production-state';
import { config } from './config';
import { encryptSecret, decryptSecret } from './crypto-vault';
import { activateReceipt, approvedReceipt, ConnectionError, hasFirecrawlConnection, validateKey } from './firecrawl-connection';

// An unapproved request is quarantined separately from the live connection.
// Never send anything to a provider from the public submission or status routes.
const NS = 'faceless:integrations:firecrawl:pending:v2:';
const lifetime = 30 * 60_000;
type Client = ReturnType<typeof productionRedis>;
const format = (id: string) => id.match(/.{4}/g)!.join('-');
function derive(context: string) {
  const secret = config.jwtSecret;
  if (!secret || secret.trim().length < 16 || secret === 'change_me_with_secure_local_secret' ||
      (process.env.STUDIO_ACCESS_PASSWORD?.length ?? 0) < 16) throw new ConnectionError('unavailable');
  return createHmac('sha256',secret).update(NS + context).digest('hex');
}
function identify(receipt: string) { return derive('cookie:' + receipt).slice(0,24); }
async function storage<T>(action: (client: Client) => Promise<T>) {
  if (!config.redisUrl) throw new ConnectionError('unavailable');
  const client = productionRedis(config.redisUrl);
  try {
    await client.connect();
    return await action(client);
  } finally {
    if (client.isOpen) await client.quit().catch(() => {});
  }
}
const reserve = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], 600) end
return n`;
export async function submitHandoff(value: string) {
  const key = validateKey(value);
  if (config.production.firecrawlKey) throw new ConnectionError('environment');
  const receipt = randomBytes(32).toString('hex');
  const id = identify(receipt);
  return storage(async client => {
    if (await hasFirecrawlConnection(client)) throw new ConnectionError('environment');
    // Bound storage and encryption work. Neither a URL nor a client-chosen
    // public identifier may name or overwrite a pending entry.
    const count = await client.eval(reserve, {keys:[NS + 'limit'],arguments:[]});
    if (typeof count !== 'number' || count > 12) throw new ConnectionError('limited');
    const expiresAt = Date.now() + lifetime;
    const envelope = encryptSecret(key, derive('hold:' + id + ':' + expiresAt));
    const result = await client.set(NS + id, JSON.stringify({expiresAt, envelope}), {NX:true, PX:lifetime});
    if (result !== 'OK') throw new ConnectionError('unavailable');
    console.info('[studio-check] Firecrawl handoff encrypted and held for approval');
    return { receipt, status: {state: 'pending' as const, id: format(id), expiresAt} };
  });
}
export async function readHandoff(receipt?: string) {
  if (!receipt || !/^[a-f0-9]{64}$/.test(receipt)) return {state:'idle' as const};
  const id = identify(receipt);
  return storage(async client => {
    const value = await client.get(NS + id);
    if (!value) throw new ConnectionError('missing');
    if (value === 'saved') return {state: await hasFirecrawlConnection(client) ? 'saved' : 'closed'};
    if (value === 'closed') return {state: 'closed'};
    if (['invalid_key','forbidden','provider','limited','unavailable'].includes(value)) {
      throw new ConnectionError(value as 'invalid_key'|'forbidden'|'provider'|'limited'|'unavailable');
    }
    const {expiresAt} = JSON.parse(value);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new ConnectionError('missing');
    return {state:'pending' as const, id: format(id), expiresAt};
  });
}

const finishFailure = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', 1800)
return 1`;

// Only the co-located worker calls this after an operator approves one
// specific receipt via the authenticated Railway configuration. An expired,
// superseded, disconnected or consumed record cannot be used again.
export async function approvePendingFirecrawl(retry = 0) {
  const approval = approvedReceipt();
  if (!approval) return;
  await storage(async client => {
    const address = NS + approval.id;
    const blob = await client.get(address);
    if (!blob?.startsWith('{')) {
      console.info('[studio-check] Firecrawl receipt expired or already processed');
      return;
    }
    try {
      const {expiresAt, envelope} = JSON.parse(blob);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new ConnectionError('missing');
      const key = decryptSecret(envelope, derive('hold:' + approval.id + ':' + expiresAt));
      await activateReceipt({id: approval.id, expiresAt, key, address, blob});
      console.info('[studio-check] Firecrawl phone pairing verified and stored');
    } catch (error) {
      const code = error instanceof ConnectionError ? error.code : 'unavailable';
      // Another worker may own the lease. Never erase its in-flight record.
      if (code === 'limited' || code === 'provider') {
        if (retry < 2 && approval.expires > Date.now() + 45_000) {
          const timer = setTimeout(() => {
            void approvePendingFirecrawl(retry + 1).catch(() => console.info('[studio-check] Firecrawl verification unavailable'));
          }, 30_000);
          timer.unref();
        }
        console.info('[studio-check] Firecrawl verification temporarily unavailable');
        return;
      }
      const reason = code === 'environment' || code === 'missing' ? 'closed' : code;
      await client.eval(finishFailure, {keys:[address],arguments:[blob,reason]});
      console.info('[studio-check] Firecrawl handoff ended: ' + reason);
    }
  });
}
