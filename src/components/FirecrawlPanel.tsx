'use client';

import { useRef, useState } from 'react';

type Connection = {
  kind: 'none' | 'oauth' | 'key' | 'environment' | 'unavailable';
  remainingCredits: number | null;
  planCredits: number | null;
  checkedAt: string | null;
};
type Action = 'save' | 'check' | 'disconnect';
type Notice = { error: boolean; text: string };
const errors = {
  unauthorized: 'Sign in as the Studio owner, then try again.',
  invalid_key: 'Firecrawl rejected the key. Copy the entire active key from the correct team.',
  forbidden: 'Check team access in Firecrawl. Allow Usage read permission to verify credits.',
  provider: 'Firecrawl could not verify the connection. Try again in a moment.',
  limited: 'Firecrawl is limiting requests. Wait a minute before checking again.',
  environment: 'This connection is managed by Railway. Update it in the web service settings.',
  unavailable: 'Secure storage is unavailable. Check the Studio storage and encryption settings.',
  bad_request: 'Check the key and try again. Paste only the key, without a variable name.',
  missing: 'Connect Firecrawl before checking credits.',
};
const labels = {
  none: 'Disconnected', key: 'Connected by key', oauth: 'Connected', environment: 'Managed by Railway', unavailable: 'Unavailable',
};
const number = (value: number) => value.toLocaleString('en-US');

export default function FirecrawlPanel({ initial, result }: {
  initial: Connection;
  result?: 'connected' | 'cancelled' | 'failed';
}) {
  const [status, setStatus] = useState(initial);
  const [busy, setBusy] = useState<Action | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(() => {
    if (result === 'cancelled') return { error: false, text: 'Firecrawl sign-in was cancelled.' };
    if (result === 'failed') return { error: true, text: 'Connection failed. Check that you can access the team or use an API key below.' };
    if (result === 'connected' && initial.kind === 'oauth') return { error: false, text: 'Firecrawl connected. Check the credit balance for your selected team.' };
    return null;
  });
  const field = useRef<HTMLInputElement>(null);
  const { kind, remainingCredits, planCredits, checkedAt } = status;
  const saved = kind === 'key' || kind === 'oauth';
  const active = saved || kind === 'environment';

  async function submit(action: Action) {
    if (busy) return;
    const key = action === 'save' ? field.current?.value.trim() : undefined;
    if (field.current) field.current.value = '';
    if (action === 'save' && !key) {
      setNotice({ error: true, text: 'Paste your Firecrawl key first.' });
      field.current?.focus();
      return;
    }
    setBusy(action);
    setNotice(null);
    setConfirm(false);
    try {
      const response = await fetch('/api/firecrawl', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'save' ? { action, key } : { action }),
      });
      const body = await response.json() as
        { ok: true; connection: Connection } | { ok: false; error: keyof typeof errors };
      if (!body.ok || !response.ok) {
        const text = !body.ok && Object.hasOwn(errors, body.error) ? errors[body.error] : errors.provider;
        setNotice({ error: true, text });
        return;
      }
      setStatus(body.connection);
      setNotice({ error: false, text: action === 'disconnect'
        ? 'Disconnected from Studio. Revoke access in Firecrawl to remove the grant or key there too.'
        : action === 'save' ? 'Key verified and saved.' : 'Connection checked.' });
    } catch {
      setNotice({ error: true, text: 'No confirmation from Studio. Refresh this page to check the current connection.' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="firecrawl-title" className="rounded-3xl border border-ink-700 bg-ink-900/80 shadow-xl">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 p-5 sm:p-7">
        <div className="flex items-center gap-3">
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-orange-400/10 text-orange-400">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-7 w-7" fill="currentColor">
              <path fillRule="evenodd" d="M13 1c.4 4-2 6-4 8.2C8 8 7.4 6.8 7.5 5.5 4.7 8 3 11.3 3 14.2a9 9 0 1 0 18 0C21 9 17.5 4.4 13 1Zm-.4 10c-.4 3.1-4.3 4.6-4.3 7.2a3.7 3.7 0 0 0 7.4 0c0-2.1-1.2-5-3.1-7.2Z"/>
            </svg>
          </span>
          <div>
            <p className="text-xs font-medium uppercase tracking-widest text-ink-300">Web research</p>
            <h1 id="firecrawl-title" className="text-2xl font-semibold tracking-tight">Firecrawl</h1>
          </div>
        </div>
        <span className="tag gap-2"><span className={active ? 'h-2 w-2 rounded-full bg-signal-400' : 'h-2 w-2 rounded-full bg-ink-400'} />{labels[kind]}</span>
      </header>

      <div className="space-y-5 p-5 sm:p-7">
        <div role="status" aria-live="polite" className="empty:hidden">
          {notice && <p className={notice.error ? 'text-sm text-accent-400' : 'text-sm text-signal-400'}>{notice.text}</p>}
        </div>
        {kind === 'unavailable' && <p className="text-sm text-accent-400">{errors.unavailable}</p>}
        {active && (
          <div className="space-y-4">
            <div>
              <h2 className="text-sm text-ink-200">Team credits remaining</h2>
              <p className="mt-1 text-3xl font-semibold tabular-nums">
                {remainingCredits === null ? 'Unknown' : number(remainingCredits)}
                {planCredits !== null && <span className="text-base font-normal text-ink-300"> / {number(planCredits)}</span>}
              </p>
              {remainingCredits !== null && planCredits !== null && planCredits > 0 &&
                <progress aria-label="Team credits remaining" className="mt-3 block h-2 w-full accent-signal-500" value={Math.max(0, Math.min(remainingCredits, planCredits))} max={planCredits} />}
              {checkedAt && <p className="mt-2 text-xs text-ink-300">Last checked <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' })} UTC</time></p>}
            </div>
            {kind === 'environment' && <p className="text-sm text-ink-300">Railway supplies this key. Manage it in the web service variables.</p>}
            <div className="flex flex-wrap gap-3">
              <button type="button" className="btn-primary grow disabled:opacity-60" disabled={!!busy}
                onClick={() => submit('check')}>{busy === 'check' ? 'Checking…' : 'Check connection'}</button>
              <a href="/autopilot" className="btn-secondary grow">Open Autopilot →</a>
            </div>
            {saved && (confirm ? (
              <div className="space-y-3 rounded-xl border border-ink-700 p-4">
                <p className="text-sm">Remove this connection from Studio? This only removes local access. Revoke the {kind === 'key' ? 'key' : 'authorization'} in Firecrawl separately.</p>
                <div className="flex flex-wrap gap-3">
                  <button type="button" className="btn-secondary grow" onClick={() => setConfirm(false)}>Cancel</button>
                  <button type="button" className="btn-secondary grow text-accent-400" onClick={() => submit('disconnect')}>Confirm disconnect</button>
                </div>
              </div>
            ) : (
              <button type="button" className="min-h-11 w-full text-sm text-ink-300 hover:text-ink-50" disabled={!!busy}
                onClick={() => setConfirm(true)}>{busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect from Studio'}</button>
            ))}
          </div>
        )}
        {kind === 'none' && (
          <>
            <form action="/api/firecrawl/start" method="post" className="space-y-3">
              <p className="text-sm leading-relaxed text-ink-200">
                Choose your existing Firecrawl team. This grants Studio full API access to that team, including use of its credits. Offline refresh keeps the connection active when you close Studio. You can revoke access in Firecrawl.
              </p>
              <button className="btn-primary w-full gap-2 disabled:opacity-60" disabled={!!busy} type="submit">
                Connect Firecrawl <span aria-hidden="true">↗</span>
              </button>
            </form>
            <form method="post" autoComplete="off" onSubmit={event => { event.preventDefault(); void submit('save'); }}
              className="space-y-3 border-t border-ink-700 pt-5">
              <label htmlFor="firecrawl-key" className="block font-semibold">Use an API key</label>
              <input id="firecrawl-key" ref={field} type="password" required autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck={false} disabled={!!busy} aria-describedby="key-help" placeholder="Paste Firecrawl API key"
                className="block min-h-12 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-950 px-4 py-3 text-base placeholder:text-ink-400 focus:border-signal-400 focus:outline-none focus:ring-1 focus:ring-signal-400" />
              <p id="key-help" className="text-sm leading-relaxed text-ink-300">
                Allow <strong className="text-ink-100">Usage read</strong> to check credits and search access for research. Paste only the key. Studio stores it encrypted on the server.
              </p>
              <button type="submit" disabled={!!busy} className="btn-secondary w-full disabled:opacity-60">{busy === 'save' ? 'Verifying…' : 'Verify and save key'}</button>
              <a href="https://www.firecrawl.dev/app/api-keys" target="_blank" rel="noopener noreferrer" className="block py-2 text-center text-sm text-signal-400">Manage Firecrawl keys ↗</a>
            </form>
          </>
        )}
      </div>
    </section>
  );
}
