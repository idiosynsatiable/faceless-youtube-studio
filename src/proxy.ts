import { NextResponse, type NextRequest } from 'next/server';

async function matchesCredentials(authorization: string | null, password: string): Promise<boolean> {
  if (!authorization?.startsWith('Basic ')) return false;
  let supplied: string;
  try {
    supplied = atob(authorization.slice(6));
  } catch {
    return false;
  }

  const encoder = new TextEncoder();
  const expected = encoder.encode(`owner:${password}`);
  const actual = Uint8Array.from(supplied, (character) => character.charCodeAt(0));
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', expected),
    crypto.subtle.digest('SHA-256', actual)
  ]);
  const rightBytes = new Uint8Array(right);
  return new Uint8Array(left).reduce((diff, byte, index) => diff | (byte ^ rightBytes[index]), 0) === 0;
}

export async function proxy(request: NextRequest) {
  const route = request.nextUrl.pathname;
  // The phone setup page serves a blank form. The dedicated endpoint has
  // its own expiring, insert-only device authorization, never a Studio login.
  if ((['/connect/firecrawl', '/connect/openai'].includes(route) && ['GET', 'HEAD'].includes(request.method)) ||
      (['/api/firecrawl/pair', '/api/firecrawl/handoff', '/api/openai/pair'].includes(route) && request.method === 'POST')) {
    const setup = NextResponse.next();
    setup.headers.set('Cache-Control', 'private, no-store');
    setup.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    setup.headers.set('Referrer-Policy', 'same-origin');
    setup.headers.set('Content-Security-Policy', "frame-ancestors 'none'; connect-src 'self'; form-action 'none'; base-uri 'none'; object-src 'none'");
    return setup;
  }
  if (['/', '/pricing', '/api/health', '/api/firecrawl/client', '/api/billing/webhook', '/api/youtube/callback', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'].includes(route)) {
    return NextResponse.next();
  }

  const password = process.env.STUDIO_ACCESS_PASSWORD;
  if (!password && process.env.NODE_ENV !== 'production') return NextResponse.next();
  if (!password || password.length < 16) {
    return NextResponse.json({ error: 'Studio access has not been configured.' }, { status: 503 });
  }
  if (!(await matchesCredentials(request.headers.get('Authorization'), password))) {
    return new NextResponse('Sign in to Faceless YouTube Studio with the username owner.', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="Faceless YouTube Studio", charset="UTF-8"', 'Cache-Control': 'no-store' }
    });
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && (fetchSite === 'cross-site' || fetchSite === 'same-site')) {
    return NextResponse.json({ error: 'cross_site_request' }, { status: 403 });
  }

  const response = NextResponse.next();
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
