import type { RuntimeConfig } from './config';
import { getPrisma } from './db';

export const YOUTUBE_OPERATOR_EMAIL = process.env.OPERATOR_EMAIL ?? 'operator@faceless-studio.local';
export const YOUTUBE_RETURN_COOKIE = 'youtube_oauth_return';

export function youtubeReturnPath(destination: string | null | undefined): '/autopilot' | '/uploads' {
  return destination === 'autopilot' ? '/autopilot' : '/uploads';
}

export function youtubeConnectionSetup(config: Pick<RuntimeConfig, 'youtube' | 'databaseUrl' | 'jwtSecret'>) {
  const missing = [
    ...(!config.youtube.enabled ? ['Google OAuth client ID and secret'] : []),
    ...(!config.databaseUrl ? ['PostgreSQL connection'] : []),
    ...(config.jwtSecret.length < 16 || config.jwtSecret === 'change_me_with_secure_local_secret' ? ['unique JWT_SECRET'] : [])
  ];
  return missing;
}

export async function readYouTubeConnection(config: RuntimeConfig) {
  const missing = youtubeConnectionSetup(config);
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
      select: { youtubeChannelId: true, name: true, oauthTokenUpdatedAt: true },
      orderBy: { oauthTokenUpdatedAt: 'desc' }
    });
    if (!channel?.youtubeChannelId || !channel.oauthTokenUpdatedAt) return { status: 'disconnected' as const };
    return { status: 'saved' as const, channelId: channel.youtubeChannelId, name: channel.name, verifiedAt: channel.oauthTokenUpdatedAt.toISOString() };
  } catch {
    return { status: 'unavailable' as const };
  }
}
