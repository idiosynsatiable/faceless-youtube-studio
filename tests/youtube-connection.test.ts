import { describe, expect, it } from 'vitest';
import { youtubeConnectionSetup, youtubeReturnPath } from '@/lib/youtube-connection';
import { loadConfig } from '@/lib/config';

describe('YouTube connection setup', () => {
  it('limits the OAuth callback to workspace routes', () => {
    expect(youtubeReturnPath('autopilot')).toBe('/autopilot');
    expect(youtubeReturnPath('uploads')).toBe('/uploads');
    expect(youtubeReturnPath(undefined)).toBe('/uploads');
    expect(youtubeReturnPath('//example.com')).toBe('/uploads');
    expect(youtubeReturnPath('https://example.com')).toBe('/uploads');
  });

  it('requires Google credentials, persistent storage, and an operator encryption secret', () => {
    const config = loadConfig();
    const youtube = { ...config.youtube, enabled: false };
    expect(youtubeConnectionSetup({ youtube, databaseUrl: '', jwtSecret: 'change_me_with_secure_local_secret' })).toEqual([
      'Google OAuth client ID and secret', 'PostgreSQL connection', 'unique JWT_SECRET'
    ]);
    expect(youtubeConnectionSetup({
      youtube: { ...youtube, enabled: true }, databaseUrl: 'postgresql://database/studio', jwtSecret: 'unique-test-vault-key-123'
    })).toEqual([]);
  });
});
