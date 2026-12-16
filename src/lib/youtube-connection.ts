import type { RuntimeConfig } from './config';
import { youtubeClient } from './youtube-client-store';
import { getPrisma } from './db';

export const YOUTUBE_OPERATOR_EMAIL = process.env.OPERATOR_EMAIL ?? 'operator@faceless-studio.local';
export const YOUTUBE_RETURN_COOKIE = 'youtube_oauth_return';

export function youtubeReturnPath(destination: string | null | undefined): '/autopilot' | '/uploads' {
  return destination === 'autopilot' ? '/autopilot' : '/uploads';
}

// Google can return a subset of requested scopes or a combined grant from an
// earlier authorization. Check complete scope names, never substrings.
export function hasYouTubePermissions(scope: string | null | undefined): boolean {
  const granted = new Set((scope ?? '').trim().split(/\s+/));
  const allows = (name: string) => granted.has('https://www.googleapis.com/auth/' + name);
  return (allows('youtube.readonly') && allows('youtube.upload')) ||
    allows('youtube') || allows('youtube.force-ssl') || allows('youtubepartner');
}

export function validYouTubeCallback(appUrl: string, redirectUri: string): boolean {
  try {
    const app = new URL(appUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(app.hostname);
    if (app.protocol !== 'https:' && !(loopback && app.protocol === 'http:')) return false;
    if (appUrl !== app.origin && appUrl !== app.origin + '/') return false;
    return redirectUri === app.origin + '/api/youtube/callback';
  } catch {
    return false;
  }
}

export function youtubeConnectionSetup(config: Pick<RuntimeConfig, 'appUrl' | 'youtube' | 'databaseUrl' | 'jwtSecret'>) {
  const missing = [
    ...(!config.youtube.enabled || !config.youtube.clientId.trim() || !config.youtube.clientSecret.trim()
      ? ['Google OAuth client ID and secret'] : []),
    ...(!config.databaseUrl.trim() ? ['PostgreSQL connection'] : []),
    ...(config.jwtSecret.trim().length < 16 || config.jwtSecret.trim() === 'change_me_with_secure_local_secret' ? ['unique JWT_SECRET'] : []),
    ...(!validYouTubeCallback(config.appUrl, config.youtube.redirectUri)
      ? ['YOUTUBE_REDIRECT_URI matching the Studio origin plus /api/youtube/callback'] : [])
  ];
  return missing;
}

export async function readYouTubeConnection(config: RuntimeConfig) {
  const youtube = await youtubeClient(config).catch(() => null);
  if (!youtube) return { status: 'unavailable' as const };
  const missing = youtubeConnectionSetup({ ...config, youtube });
  if (missing.length) return { status: 'setup' as const, missing };
  const prisma = getPrisma();
  if (!prisma) return { status: 'unavailable' as const };
  try {
    const targetId = config.autonomy.targetChannelId;
    const channel = await prisma.channel.findFirst({
      where: {
        user: { email: YOUTUBE_OPERATOR_EMAIL },
        oauthConnected: true,
        oauthRefreshTokenCipher: { not: null },
        oauthRefreshTokenIv: { not: null },
        oauthRefreshTokenAuthTag: { not: null },
        ...(targetId ? { youtubeChannelId: targetId } : {})
      },
      select: { youtubeChannelId: true, name: true, oauthTokenUpdatedAt: true, oauthScope: true },
      orderBy: { oauthTokenUpdatedAt: 'desc' }
    });
    if (!channel?.youtubeChannelId || !channel.oauthTokenUpdatedAt || !hasYouTubePermissions(channel.oauthScope)) {
      return { status: 'disconnected' as const };
    }
    return { status: 'saved' as const, channelId: channel.youtubeChannelId, name: channel.name, verifiedAt: channel.oauthTokenUpdatedAt.toISOString() };
  } catch {
    return { status: 'unavailable' as const };
  }
}
