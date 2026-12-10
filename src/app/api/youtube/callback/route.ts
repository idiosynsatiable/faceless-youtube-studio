import { NextResponse, type NextRequest } from 'next/server';
import { config } from '@/lib/config';
import { getPrisma } from '@/lib/db';
import {
  exchangeAuthorizationCode,
  verifyTargetChannel,
  YouTubeClientError,
  type YouTubeChannelInfo
} from '@/lib/youtube-client';
import { encryptSecret, CryptoVaultError } from '@/lib/crypto-vault';
import { YOUTUBE_OPERATOR_EMAIL, YOUTUBE_RETURN_COOKIE, youtubeConnectionSetup, youtubeReturnPath } from '@/lib/youtube-connection';

export const runtime = 'nodejs';



export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const error = searchParams.get('error');
  if (!config.youtube.enabled) {
    return NextResponse.json(
      { ok: false, reason: 'integration_disabled', detail: 'YouTube OAuth is not configured.' },
      { status: 503 }
    );
  }
  if (error) {
    return NextResponse.json({ ok: false, reason: 'oauth_error', detail: error }, { status: 400 });
  }
  if (!code || !state) {
    return NextResponse.json({ ok: false, reason: 'missing_parameters' }, { status: 400 });
  }

  if (request.cookies.get('youtube_oauth_state')?.value !== state) {
    return NextResponse.json({ ok: false, reason: 'invalid_state' }, { status: 403 });
  }

  const missing = youtubeConnectionSetup(config);
  if (missing.length) {
    return NextResponse.json({ ok: false, reason: 'connection_setup_required', missing }, { status: 503 });
  }

  let tokens;
  try {
    tokens = await exchangeAuthorizationCode(code);
  } catch (err) {
    const message = err instanceof YouTubeClientError ? err.message : 'token exchange failed';
    return NextResponse.json(
      { ok: false, reason: 'token_exchange_failed', detail: message },
      { status: 502 }
    );
  }

  let channelInfo: YouTubeChannelInfo;
  try {
    const lock = await verifyTargetChannel(
      tokens.accessToken,
      config.autonomy.targetHandle,
      config.autonomy.targetChannelId
    );
    if (!lock.ok) {
      return NextResponse.json(
        {
          ok: false,
          reason: 'target_channel_mismatch',
          detail: `Authorized channel ${lock.mine.title} (${lock.mine.id}) does not match ${config.autonomy.targetHandle}.`,
          authenticatedChannelId: lock.mine.id,
          expectedChannelId: lock.target.id
        },
        { status: 403 }
      );
    }
    channelInfo = lock.mine;
  } catch (err) {
    const message = err instanceof YouTubeClientError ? err.message : 'channel lookup failed';
    return NextResponse.json(
      { ok: false, reason: 'channel_lookup_failed', detail: message },
      { status: 502 }
    );
  }

  let encrypted;
  try {
    encrypted = encryptSecret(tokens.refreshToken);
  } catch (err) {
    const message = err instanceof CryptoVaultError ? err.message : 'encryption failed';
    return NextResponse.json(
      { ok: false, reason: 'encryption_failed', detail: message },
      { status: 500 }
    );
  }

  const prisma = getPrisma();
  if (!prisma) {
    return NextResponse.json(
      {
        ok: false,
        reason: 'database_unavailable',
        detail: 'Database not initialized in this environment. Apply prisma migrate deploy and set DATABASE_URL.'
      },
      { status: 503 }
    );
  }

  try {
    const user = await prisma.user.upsert({
      where: { email: YOUTUBE_OPERATOR_EMAIL },
      update: {},
      create: {
        email: YOUTUBE_OPERATOR_EMAIL,
        passwordHash: 'oauth-only-operator',
        subscriptionTier: 'studio'
      }
    });

    const existing = await prisma.channel.findFirst({
      where: { userId: user.id, youtubeChannelId: channelInfo.id }
    });

    const channelData = {
      userId: user.id,
      youtubeChannelId: channelInfo.id,
      name: channelInfo.title,
      niche: existing?.niche ?? 'general',
      regionFocus: channelInfo.country ?? existing?.regionFocus ?? 'US',
      language: channelInfo.defaultLanguage ?? existing?.language ?? 'en',
      oauthConnected: true,
      oauthRefreshTokenCipher: encrypted.cipher,
      oauthRefreshTokenIv: encrypted.iv,
      oauthRefreshTokenAuthTag: encrypted.authTag,
      oauthScope: tokens.scope,
      oauthTokenUpdatedAt: new Date()
    };

    const channel = existing
      ? await prisma.channel.update({ where: { id: existing.id }, data: channelData })
      : await prisma.channel.create({ data: channelData });

    const destination = youtubeReturnPath(request.cookies.get(YOUTUBE_RETURN_COOKIE)?.value);
    const redirectUrl = new URL(destination, config.appUrl);
    redirectUrl.searchParams.set('connected', channel.id);
    const response = NextResponse.redirect(redirectUrl, { status: 302 });
    response.headers.set('Cache-Control', 'no-store');
    const cookieOptions = { path: '/api/youtube/callback', maxAge: 0, secure: config.youtube.redirectUri.startsWith('https:') };
    response.cookies.set('youtube_oauth_state', '', cookieOptions);
    response.cookies.set(YOUTUBE_RETURN_COOKIE, '', cookieOptions);
    return response;
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        reason: 'persistence_failed',
        detail: err instanceof Error ? err.message : 'unknown database error'
      },
      { status: 500 }
    );
  }
}
