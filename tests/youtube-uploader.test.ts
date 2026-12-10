import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const ENV = {
  YOUTUBE_CLIENT_ID: 'test-client-id',
  YOUTUBE_CLIENT_SECRET: 'test-client-secret',
  YOUTUBE_REDIRECT_URI: 'http://localhost/api/youtube/callback'
};

let tmpFile: string;

beforeEach(async () => {
  vi.resetModules();
  Object.assign(process.env, ENV);
  tmpFile = path.join(os.tmpdir(), `vitest-upload-${Date.now()}.mp4`);
  await fs.writeFile(tmpFile, Buffer.from('FAKE-MP4-PAYLOAD'));
});

afterEach(async () => {
  await fs.rm(tmpFile, { force: true });
});

function mockFetch(handlers: Array<(url: string, init?: RequestInit) => Response>): typeof fetch {
  let i = 0;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const handler = handlers[i++];
    if (!handler) throw new Error(`unexpected fetch call ${i} for ${url}`);
    return handler(url, init);
  }) as typeof fetch;
}

describe('youtube uploader', () => {
  it('refreshes the token, initiates a resumable upload, discloses synthetic media, and PUTs the file', async () => {
    const fetcher = mockFetch([
      // 1. refresh
      () => new Response(JSON.stringify({
        access_token: 'ya29.fresh',
        expires_in: 3599,
        scope: 'https://www.googleapis.com/auth/youtube.upload',
        token_type: 'Bearer'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      // 2. init resumable
      (url, init) => {
        expect(url).toContain('/upload/youtube/v3/videos');
        const metadata = JSON.parse(String(init?.body)) as { status?: { containsSyntheticMedia?: boolean } };
        expect(metadata.status?.containsSyntheticMedia).toBe(true);
        return new Response('', {
          status: 200,
          headers: { Location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=xyz' }
        });
      },
      // 3. PUT
      (url) => {
        expect(url).toBe('https://www.googleapis.com/upload/youtube/v3/videos?upload_id=xyz');
        return new Response(JSON.stringify({
          id: 'YT_VIDEO_ID',
          status: { uploadStatus: 'uploaded' }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    ]);

    const mod = await import('@/worker/youtube-uploader');
    const result = await mod.uploadVideoToYouTube(
      {
        filePath: tmpFile,
        refreshToken: '1//refresh',
        title: 'Index funds explained',
        description: 'Educational only. Not financial advice.',
        tags: ['index funds', 'investing'],
        categoryId: '27',
        privacyStatus: 'private',
        containsSyntheticMedia: true
      },
      fetcher
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.videoId).toBe('YT_VIDEO_ID');
      expect(result.status).toBe('uploaded');
    }
  });

  it('returns refresh_failed when the token endpoint returns 400', async () => {
    const fetcher = mockFetch([
      () => new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    ]);
    const mod = await import('@/worker/youtube-uploader');
    const result = await mod.uploadVideoToYouTube(
      {
        filePath: tmpFile,
        refreshToken: '1//bad',
        title: 't',
        description: 'd',
        tags: [],
        categoryId: '27',
        privacyStatus: 'private'
      },
      fetcher
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('refresh_failed');
  });

  it('recovers a lost success response by checking the same upload session', async () => {
    const session = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=unit';
    const fetcher = mockFetch([
      () => Response.json({ access_token: 'fixture-token' }),
      () => new Response(null, { headers: { Location: session } }),
      () => { throw new Error('response lost'); },
      (url, init) => {
        expect(url).toBe(session);
        expect(init?.method).toBe('PUT');
        expect(init?.body).toBeUndefined();
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-token');
        expect(new Headers(init?.headers).get('Content-Range')).toBe('bytes */16');
        return Response.json({ id: 'testRecovered' }, { status: 201 });
      }
    ]);
    const { uploadVideoToYouTube } = await import('@/worker/youtube-uploader');
    const result = await uploadVideoToYouTube({
      filePath: tmpFile, refreshToken: 'fixture-refresh', title: 'Example', description: '',
      tags: [], categoryId: '27', privacyStatus: 'private'
    }, fetcher);
    expect(result).toMatchObject({ ok: true, videoId: 'testRecovered' });
  });

  it('returns file_unreadable when the input file does not exist', async () => {
    const mod = await import('@/worker/youtube-uploader');
    const result = await mod.uploadVideoToYouTube(
      {
        filePath: '/tmp/does-not-exist-zzz.mp4',
        refreshToken: '1//refresh',
        title: 't',
        description: 'd',
        tags: [],
        categoryId: '27',
        privacyStatus: 'private'
      },
      mockFetch([])
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('file_unreadable');
  });
});
