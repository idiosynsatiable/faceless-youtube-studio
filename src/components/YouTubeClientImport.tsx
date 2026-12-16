'use client';

import { useRef, useState } from 'react';

const errors = {
  invalid_client: 'Check that you downloaded the JSON for a Web application with its client secret.',
  origin: 'Open Uploads directly in your Studio browser tab, then try again.',
  configured: 'Studio already has a Google client. Refresh this page to check the connection.',
  unavailable: 'Studio could not save this client. Check secure storage, then try again.',
  callback: 'Check the Studio redirect URI above against the one you registered in Google Cloud.',
  bad_request: 'Select the original Web application JSON from Google Cloud and try again.',
};
const unconfirmed = 'Studio did not confirm the import. Refresh this page to check before trying again.';
const link = 'font-semibold text-signal-400 underline underline-offset-4 hover:text-ink-50';
const maxBytes = 16 * 1024;

function parseClient(text: string, redirectUri: string) {
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || !('web' in data) || 'installed' in data ||
      !data.web || typeof data.web !== 'object') return { error: errors.invalid_client };
  const { client_id: clientId, client_secret: clientSecret, redirect_uris: redirects } = data.web as Record<string, unknown>;
  if (typeof clientId !== 'string' || clientId.length > 256 ||
      !/^[0-9]+(?:-[A-Za-z0-9_-]+)?\.apps\.googleusercontent\.com$/.test(clientId) ||
      typeof clientSecret !== 'string' || !/^[A-Za-z0-9._~-]{16,256}$/.test(clientSecret)) {
    return { error: errors.invalid_client };
  }
  if (!Array.isArray(redirects) || !redirects.includes(redirectUri)) {
    return { error: 'This file is missing the exact redirect URI above. Add it to the Web client in Google Cloud, save, then use an updated JSON file.' };
  }
  // Discard other project details and any endpoints supplied in the file.
  return { body: { clientId, clientSecret, redirectUri } };
}

export default function YouTubeClientImport({ redirectUri }: { redirectUri: string }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [selected, setSelected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [copy, setCopy] = useState('');

  async function copyUri() {
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopy('Redirect URI copied.');
    } catch {
      setCopy('Press and hold the URI to copy it manually.');
    }
  }

  async function save() {
    if (locked.current) return;
    const field = fileInput.current;
    const file = field?.files?.[0];
    if (!field || !file) return;
    field.value = '';
    setSelected(false);
    if (redirectUri !== window.location.origin + '/api/youtube/callback') {
      setNotice('This tab uses a different address. Open Uploads on the Studio domain shown in the redirect URI.');
      return;
    }
    if (!file.size || file.size > maxBytes) {
      setNotice('Choose a nonempty Google client JSON file up to 16 KB.');
      return;
    }
    locked.current = true;
    setBusy(true);
    setNotice('');
    const controller = new AbortController();
    try {
      const client = await file.text().then(text => parseClient(text, redirectUri)).catch(() => null);
      if (!client?.body) {
        setNotice(client?.error ?? errors.bad_request);
        return;
      }
      const timer = window.setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await fetch('/api/youtube/client', {
          method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
          cache: 'no-store', referrerPolicy: 'same-origin', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(client.body),
        });
        const result = await response.json() as { ok?: boolean; error?: keyof typeof errors };
        if (response.ok && result?.ok === true) {
          window.location.reload();
          return;
        }
        setNotice(typeof result?.error === 'string' && Object.hasOwn(errors, result.error)
          ? errors[result.error] : unconfirmed);
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      setNotice(unconfirmed);
    } finally {
      setBusy(false);
      locked.current = false;
    }
  }

  return (
    <section aria-labelledby="youtube-import-title" className="min-w-0 space-y-4 rounded-2xl border border-ink-700 bg-ink-950 p-4 sm:p-5">
      <header className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-widest text-signal-400">Owner setup</p>
        <h3 id="youtube-import-title" className="text-lg font-semibold">Set up YouTube with Google Cloud</h3>
        <p className="text-sm text-ink-300">Use one Google Cloud project for all three steps. Each link opens a new tab.</p>
      </header>
      <ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed text-ink-200 marker:text-signal-400">
        <li>
          Open <a className={link} target="_blank" rel="noopener noreferrer" href="https://console.cloud.google.com/apis/library/youtube.googleapis.com">YouTube Data API v3</a>.
          Select or create your project and tap <strong>Enable</strong>.
        </li>
        <li>
          Set up <a className={link} target="_blank" rel="noopener noreferrer" href="https://console.cloud.google.com/auth/branding">Google Auth Platform</a>.
          For a personal account, choose <strong>External</strong>. While testing, add the channel owner’s Google email under{' '}
          <a className={link} target="_blank" rel="noopener noreferrer" href="https://console.cloud.google.com/auth/audience">Audience → Test users</a>.
          In <a className={link} target="_blank" rel="noopener noreferrer" href="https://console.cloud.google.com/auth/scopes">Data Access</a>,
          add <code>youtube.readonly</code> and <code>youtube.upload</code>.
        </li>
        <li>
          In <a className={link} target="_blank" rel="noopener noreferrer" href="https://console.cloud.google.com/auth/clients">Clients</a>,
          choose <strong>Create client → Web application</strong>. Paste this exact address under <strong>Authorized redirect URIs</strong>.
          Select <strong>Create</strong> and download the JSON immediately.
        </li>
      </ol>
      <div className="space-y-2 rounded-xl border border-ink-700 bg-ink-900 p-3">
        <p className="text-xs font-medium text-ink-300">Authorized redirect URI</p>
        <code className="block select-all break-all text-sm text-ink-50">{redirectUri}</code>
        <button type="button" className="btn-secondary min-h-11 w-full sm:w-auto" onClick={() => void copyUri()}>Copy redirect URI</button>
        <p role="status" className="text-sm text-signal-400 empty:hidden">{copy}</p>
      </div>
      <div className="space-y-3 border-t border-ink-800 pt-4">
        <h4 className="font-semibold">Import the Web client</h4>
        <p id="youtube-import-help" className="text-sm leading-relaxed text-ink-300">
          Select the JSON file from Downloads (up to 16 KB). This browser checks it first. Only the client ID, secret and redirect URI go to your Studio when you save. Keep the file private.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="btn-secondary min-h-12 cursor-pointer focus-within:ring-2 focus-within:ring-signal-400">
            <input ref={fileInput} type="file" accept=".json,application/json" className="sr-only" disabled={busy}
              aria-describedby="youtube-import-help youtube-import-status" autoComplete="off"
              onChange={event => { setSelected(!!event.currentTarget.files?.length); setNotice(''); }} />
            {selected ? 'Change JSON file' : 'Choose JSON file'}
          </label>
          <button type="button" className="btn-primary min-h-12 disabled:opacity-60" disabled={busy || !selected}
            onClick={() => void save()}>{busy ? 'Checking and saving…' : 'Save Google client'}</button>
        </div>
        <p id="youtube-import-status" role="status" className={notice ? 'text-sm text-orange-300' : 'text-sm text-signal-400 empty:hidden'}>
          {notice || (selected ? 'File selected. Ready to save.' : '')}
        </p>
        <p className="text-sm leading-relaxed text-ink-200">
          After the page refreshes, tap <strong>Connect YouTube</strong>. Choose your channel and allow channel access and uploads.
          Google can keep Studio connected while you’re away. Connecting alone uploads nothing.
        </p>
      </div>
    </section>
  );
}
