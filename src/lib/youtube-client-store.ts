// Server side only. The OAuth Web client is separate from the channel grant.
// A file import cannot overwrite server configuration or an existing client.
import { createHmac } from 'node:crypto';
import { productionRedis } from '@/autonomy/production-state';
import { encryptSecret, decryptSecret } from './crypto-vault';
import type { RuntimeConfig } from './config';

type Settings = Pick<RuntimeConfig, 'youtube' | 'appUrl' | 'redisUrl' | 'jwtSecret'>;
type Client = Pick<Settings['youtube'], 'clientId' | 'clientSecret' | 'redirectUri'>;
const STORE = 'faceless:integrations:youtube:web-client:v1';

export function validGoogleClient(data: Partial<Record<keyof Client, unknown>>): data is Client {
  return typeof data.clientId === 'string' && data.clientId.length <= 256 &&
    /^[0-9]+(?:-[A-Za-z0-9_-]+)?\.apps\.googleusercontent\.com$/.test(data.clientId) &&
    typeof data.clientSecret === 'string' && /^[A-Za-z0-9._~-]{16,256}$/.test(data.clientSecret) &&
    typeof data.redirectUri === 'string';
}

function vault(settings: Settings) {
  if (settings.jwtSecret.trim().length < 16 || settings.jwtSecret.trim() === 'change_me_with_secure_local_secret' ||
      !settings.redisUrl) throw new Error('Client storage unavailable');
  return createHmac('sha256', settings.jwtSecret).update(STORE + ':' + settings.appUrl).digest('hex');
}

export async function saveGoogleClient(settings: Settings, input: Client) {
  if (settings.youtube.enabled || settings.youtube.clientId || settings.youtube.clientSecret) return false;
  if (!validGoogleClient(input) || input.redirectUri !== settings.youtube.redirectUri ||
      input.redirectUri !== new URL(settings.appUrl).origin + '/api/youtube/callback') throw new Error('Invalid client');
  const { clientId, clientSecret, redirectUri } = input;
  const payload = encryptSecret(JSON.stringify({ clientId, clientSecret, redirectUri }), vault(settings));
  const redis = productionRedis(settings.redisUrl);
  try {
    await redis.connect();
    return await redis.set(STORE, JSON.stringify(payload), { NX: true }) === 'OK';
  } finally {
    if (redis.isOpen) await redis.quit().catch(() => {});
  }
}

// Resolve per request. Never mutate global config or merge partial sources.
export async function youtubeClient(settings: Settings): Promise<Settings['youtube']> {
  const env = settings.youtube;
  if (env.enabled || env.clientId || env.clientSecret || !settings.redisUrl) return env;
  const redis = productionRedis(settings.redisUrl);
  try {
    await redis.connect();
    const saved = await redis.get(STORE);
    if (!saved) return env;
    const value = JSON.parse(decryptSecret(JSON.parse(saved), vault(settings)));
    if (!value || !validGoogleClient(value) || value.redirectUri !== env.redirectUri) throw new Error('Client unavailable');
    return { enabled: true, clientId: value.clientId, clientSecret: value.clientSecret, redirectUri: env.redirectUri };
  } finally {
    if (redis.isOpen) await redis.quit().catch(() => {});
  }
}
