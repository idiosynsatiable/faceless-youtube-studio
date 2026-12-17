// YouTube OAuth abstraction. Disabled-safe by default.

import { config } from './config';

export interface OAuthState {
  enabled: boolean;
  redirectUri: string;
  clientId: string;
}

export function oauthState(): OAuthState {
  return {
    enabled: config.youtube.enabled,
    redirectUri: config.youtube.redirectUri,
    clientId: config.youtube.clientId
  };
}

export function buildAuthorizeUrl(state: string, scopes: string[] = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'], client = config.youtube): string | null {
  if (!client.enabled) return null;
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export interface DisabledModeResponse {
  ok: false;
  reason: 'integration_disabled';
  detail: string;
}

export const disabledOAuthResponse: DisabledModeResponse = {
  ok: false,
  reason: 'integration_disabled',
  detail: 'Import the Google Web client on the Uploads page first.'
};
