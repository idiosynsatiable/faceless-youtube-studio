// Server-side only. The pairing route checks owner approval before calling save.
// Existing deployment credentials always win, even during a concurrent import.
import { createHmac } from 'node:crypto';
import { productionRedis } from '@/autonomy/production-state';
import { config } from './config';
import { decryptSecret, encryptSecret } from './crypto-vault';

const STORE = 'faceless:integrations:openai:project-key:v1';
const projectKey = /^sk-proj-[a-zA-Z0-9_-]{24,512}$/;
type Outcome = 'saved' | 'invalid' | 'occupied' | 'unavailable';
type Client = ReturnType<typeof productionRedis>;

function fromEnvironment() {
  return Boolean(process.env.OPENAI_API_KEY || config.ai.enabled || config.ai.apiKey);
}

async function storage<T>(run: (client: Client, secret: string) => Promise<T>): Promise<T> {
  try {
    const { appUrl, jwtSecret, redisUrl } = config;
    const origin = new URL(appUrl).origin;
    if (!redisUrl || !origin.startsWith('https://') || (appUrl !== origin && appUrl !== origin + '/') ||
        jwtSecret.trim().length < 32 || jwtSecret.trim() === 'change_me_with_secure_local_secret') {
      throw new Error();
    }
    const secret = createHmac('sha256', jwtSecret).update(STORE + ':' + origin).digest('hex');
    const client = productionRedis(redisUrl);
    try {
      await client.connect();
      return await run(client, secret);
    } finally {
      if (client.isOpen) await client.quit().catch(() => {});
    }
  } catch {
    throw new Error('OpenAI credential storage unavailable');
  }
}

export async function loadStudioOpenAIKey(): Promise<string> {
  if (fromEnvironment()) return '';
  return storage(async (client, secret) => {
    const stored = await client.get(STORE);
    if (stored === null) return '';
    const value = decryptSecret(JSON.parse(stored), secret);
    if (!projectKey.test(value)) throw new Error();
    return value;
  });
}

export async function studioOpenAIConfigured(): Promise<boolean> {
  return fromEnvironment() || Boolean(await loadStudioOpenAIKey());
}

export async function saveStudioOpenAIKey(value: string, fetchImpl: typeof fetch = fetch): Promise<Outcome> {
  if (fromEnvironment()) return 'occupied';
  if (typeof value !== 'string' || !projectKey.test(value)) return 'invalid';
  try {
    return await storage<Outcome>(async (client, secret) => {
      if (await client.exists(STORE)) return 'occupied';
      const response = await fetchImpl('https://api.openai.com/v1/models', {
        method: 'GET', headers: { Authorization: 'Bearer ' + value },
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000)
      });
      if (response.status === 401) return 'invalid';
      if (response.status !== 200) return 'unavailable';
      const catalog = await response.json();
      if (!Array.isArray(catalog?.data) || !catalog.data.some((model: unknown) =>
        model && typeof model === 'object' && 'id' in model && typeof model.id === 'string' && model.id.length
      )) return 'unavailable';
      if (fromEnvironment()) return 'occupied';
      const envelope = JSON.stringify(encryptSecret(value, secret));
      return await client.set(STORE, envelope, { NX: true }) === 'OK' ? 'saved' : 'occupied';
    });
  } catch {
    return 'unavailable';
  }
}
