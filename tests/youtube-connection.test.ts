import { describe, expect, it } from 'vitest';
import {
  hasYouTubePermissions, validYouTubeCallback, youtubeConnectionSetup, youtubeReturnPath
} from '@/lib/youtube-connection';

const appUrl = 'https://studio.example';
const youtube = {
  enabled: true, clientId: 'fixture-client', clientSecret: 'fixture-value',
  redirectUri: appUrl + '/api/youtube/callback'
};
const settings = { appUrl, youtube, databaseUrl: 'postgresql://database/studio', jwtSecret: 'unique-test-vault-key-123' };

describe('YouTube connection setup', () => {
  it('limits the OAuth callback to workspace routes', () => {
    expect(youtubeReturnPath('autopilot')).toBe('/autopilot');
    expect(youtubeReturnPath('uploads')).toBe('/uploads');
    expect(youtubeReturnPath(undefined)).toBe('/uploads');
    expect(youtubeReturnPath('//example.com')).toBe('/uploads');
    expect(youtubeReturnPath('https://example.com')).toBe('/uploads');
  });

  it('requires Google credentials, persistent storage, and an operator encryption secret', () => {
    expect(youtubeConnectionSetup({
      appUrl, youtube: { ...youtube, enabled: false }, databaseUrl: '', jwtSecret: 'change_me_with_secure_local_secret'
    })).toEqual(['Google OAuth client ID and secret', 'PostgreSQL connection', 'unique JWT_SECRET']);
    expect(youtubeConnectionSetup({ ...settings, youtube: { ...youtube, clientId: '  ' } })).toEqual([
      'Google OAuth client ID and secret'
    ]);
    expect(youtubeConnectionSetup(settings)).toEqual([]);
  });

  it('checks for both upload and channel permissions, including combined grants', () => {
    const scope = 'https://www.googleapis.com/auth/youtube';
    for (const partial of [undefined, null, '', scope + '.readonly', scope + '.upload', scope + '.upload.fake',
      scope + '.readonly ' + scope + '.uploading', 'https://other.example/auth/youtube']) {
      expect(hasYouTubePermissions(partial)).toBe(false);
    }
    for (const complete of [scope, scope + '.force-ssl', scope + 'partner',
      'openid ' + scope + '.upload  ' + scope + '.readonly']) {
      expect(hasYouTubePermissions(complete)).toBe(true);
    }
  });

  it('accepts only the configured callback on the secure Studio origin or local loopback', () => {
    const suffix = '/api/youtube/callback';
    for (const origin of [appUrl, 'http://localhost:3000', 'http://127.0.0.1:3001', 'http://[::1]:3000']) {
      expect(validYouTubeCallback(origin + '/', origin + suffix)).toBe(true);
    }
    for (const origin of ['http://studio.example', 'http://localhost.example', 'https://user@studio.example',
      'https://studio.example/foo', 'invalid']) {
      expect(validYouTubeCallback(origin, origin + suffix)).toBe(false);
    }
    for (const uri of ['https://other.example' + suffix, appUrl + ':8443' + suffix, appUrl + suffix + '?extra',
      appUrl + suffix + '#hash', appUrl + suffix + '/', appUrl + '/api/youtube/oauth', '']) {
      expect(validYouTubeCallback(appUrl, uri)).toBe(false);
    }
    expect(youtubeConnectionSetup({ ...settings, appUrl: 'https://second.example' })).toEqual([
      'YOUTUBE_REDIRECT_URI matching the Studio origin plus /api/youtube/callback'
    ]);
  });
});
