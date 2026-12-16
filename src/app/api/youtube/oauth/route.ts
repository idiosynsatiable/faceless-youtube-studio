import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { youtubeClient } from '@/lib/youtube-client-store';
import { config } from '@/lib/config';
import { YOUTUBE_RETURN_COOKIE, youtubeConnectionSetup, youtubeReturnPath } from '@/lib/youtube-connection';
import { buildAuthorizeUrl, disabledOAuthResponse } from '@/lib/youtube-oauth';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const state = randomBytes(16).toString('hex');
  const youtube = await youtubeClient(config).catch(() => null);
  if (!youtube) return NextResponse.json({ ok: false, reason: 'storage_unavailable' }, { status: 503 });
  const url = buildAuthorizeUrl(state, undefined, youtube);
  if (!url) {
    return NextResponse.json(disabledOAuthResponse, { status: 503 });
  }
  const missing = youtubeConnectionSetup({ ...config, youtube });
  if (missing.length) {
    return NextResponse.json({ ok: false, reason: 'connection_setup_required', missing }, { status: 503 });
  }
  const params = new URL(request.url).searchParams;
  const response = params.get('connect') === '1'
    ? NextResponse.redirect(url, { status: 302 })
    : NextResponse.json({ ok: true, authorizeUrl: url, state });
  const cookieOptions = {
    httpOnly: true, sameSite: 'lax' as const, secure: config.youtube.redirectUri.startsWith('https:'),
    path: '/api/youtube/callback', maxAge: 600
  };
  response.cookies.set('youtube_oauth_state', state, cookieOptions);
  response.cookies.set(YOUTUBE_RETURN_COOKIE, youtubeReturnPath(params.get('returnTo')).slice(1), cookieOptions);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
