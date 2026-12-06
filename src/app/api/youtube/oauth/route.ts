import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { buildAuthorizeUrl, disabledOAuthResponse } from '@/lib/youtube-oauth';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const state = randomBytes(16).toString('hex');
  const url = buildAuthorizeUrl(state);
  if (!url) {
    return NextResponse.json(disabledOAuthResponse, { status: 503 });
  }
  const response = new URL(request.url).searchParams.get('connect') === '1'
    ? NextResponse.redirect(url, { status: 302 })
    : NextResponse.json({ ok: true, authorizeUrl: url, state });
  response.cookies.set('youtube_oauth_state', state, {
    httpOnly: true, sameSite: 'lax', secure: new URL(url).searchParams.get('redirect_uri')?.startsWith('https:'),
    path: '/api/youtube/callback', maxAge: 600
  });
  return response;
}
