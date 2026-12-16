'use client';

import { useEffect, useRef, useState } from 'react';

const sessionName = 'faceless.firecrawl.pair.v1';
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const errors = {
  approval_required: 'Approval expired. Tap Verify and save key to check again.',
  invalid_key: 'Check that you pasted the complete active Firecrawl key.',
  forbidden: 'Check that your Firecrawl key has permission to read usage.',
  limited: 'Please wait a minute before trying again.',
  provider: 'Firecrawl could not verify the key right now. Try again shortly.',
  unavailable: 'Studio is temporarily unavailable. Please try again later.',
  closed: 'This setup is closed. Return to your ChatGPT conversation for help.',
  bad_request: 'Paste just the Firecrawl key without the variable name.',
};
type Balance = { remainingCredits: number; planCredits: number | null };
type Reply = ({ ok: true } & (Balance | { ready: true } | { saved: true })) | { ok: false; error: keyof typeof errors };

function deviceBytes() {
  // Only the random browser secret survives a reload of this tab.
  let stored: string | null = null;
  try { stored = sessionStorage.getItem(sessionName); } catch { /* Storage disabled. */ }
  if (stored && /^[0-9a-f]{64}$/.test(stored)) {
    return Uint8Array.from(stored.match(/../g)!, pair => parseInt(pair, 16));
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  try { sessionStorage.setItem(sessionName, hex(bytes)); } catch { /* Keep in memory. */ }
  return bytes;
}

async function post(body: { device: string; key?: string }): Promise<Reply> {
  const response = await fetch('/api/firecrawl/pair', {
    method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error',
    referrerPolicy: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json() as Reply;
  if (response.status === 200 && data.ok === true) return data;
  if (data.ok === false && Object.hasOwn(errors, data.error)) return data;
  throw new Error('Unconfirmed');
}

export default function FirecrawlPairing() {
  const device = useRef<Uint8Array | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const [id, setId] = useState('');
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'saving' | 'done' | 'closed'>('idle');
  const [notice, setNotice] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [balance, setBalance] = useState<Balance | null>(null);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => {
    let active = true;
    async function prepare() {
      const bytes = device.current ??= deviceBytes();
      const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
      if (active) setId(hex(new Uint8Array(hash)).slice(0, 16).match(/.{4}/g)!.join('-'));
    }
    void prepare().catch(() => {
      if (active) setNotice('Open this page in Chrome or Safari to create a pairing ID.');
    });
    return () => { active = false; stop.current?.(); };
  }, []);

  function finish(result: 'done' | 'closed') {
    if (field.current) field.current.value = '';
    device.current = null;
    try { sessionStorage.removeItem(sessionName); } catch { /* Storage disabled. */ }
    setPhase(result);
    setNotice(result === 'closed' ? errors.closed : '');
  }

  function fail(message: string) {
    setNotice(message);
    setPhase('idle');
  }

  async function save(token: string) {
    if (!field.current?.value.trim()) return fail(errors.bad_request);
    setPhase('saving');
    setNotice('');
    try {
      const result = await post({ device: token, key: field.current.value.trim() });
      if (!result.ok) return result.error === 'closed' ? finish('closed') : fail(errors[result.error]);
      if ('remainingCredits' in result && Number.isFinite(result.remainingCredits)) {
        setBalance({ remainingCredits: result.remainingCredits, planCredits: result.planCredits });
        return finish('done');
      }
      if ('saved' in result && result.saved === true) return finish('done');
    } catch {
      // The write may have completed. Recover its receipt without resending the key.
      const receipt = await post({ device: token }).catch(() => null);
      if (receipt?.ok && 'saved' in receipt && receipt.saved === true) return finish('done');
    }
    fail('Studio did not confirm the result. Try again to check for a saved connection first.');
  }

  function begin() {
    if (!id || !device.current || stop.current || phase !== 'idle') return;
    if (!field.current?.value.trim().startsWith('fc-')) return fail('Paste a Firecrawl key that starts with fc-.');
    setPhase('waiting');
    setNotice('');
    setCopyStatus('');
    const token = hex(device.current);
    const deadline = Date.now() + 20 * 60_000;
    let checking = false;
    let stopped = false;
    function cancel() {
      stopped = true;
      stop.current = null;
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    }
    function expire() {
      cancel();
      fail('The 20-minute wait ended. Tap Verify and save key to start again.');
    }
    async function check() {
      if (stopped || checking || document.visibilityState !== 'visible') return;
      if (Date.now() >= deadline) return expire();
      checking = true;
      // Deployment can interrupt approval probes. Only the device is retried.
      const data = await post({ device: token }).catch(() => null);
      checking = false;
      if (stopped || document.visibilityState !== 'visible') return;
      if (Date.now() >= deadline) return expire();
      if (!data || (!data.ok && data.error === 'unavailable')) {
        setNotice('Reconnecting to Studio…');
        return;
      }
      if (!data.ok && data.error === 'approval_required') {
        setNotice('');
        return;
      }
      cancel();
      if (!data.ok) return data.error === 'closed' ? finish('closed') : fail(errors[data.error]);
      if ('saved' in data && data.saved === true) return finish('done');
      if ('ready' in data && data.ready === true) return save(token);
      fail(errors.unavailable);
    }
    stop.current = cancel;
    const interval = window.setInterval(check, 9000);
    const timeout = window.setTimeout(expire, 20 * 60_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    void check();
  }

  async function copyId() {
    try {
      await navigator.clipboard.writeText(id);
      setCopyStatus('ID copied');
    } catch {
      setCopyStatus('Press and hold the ID to copy it');
    }
  }

  if (phase === 'done') return (
    <div role="status" className="space-y-3 p-5 sm:p-6">
      <h2 className="text-lg font-semibold text-signal-400">Key verified and saved</h2>
      {balance && <>
        <p className="text-sm text-ink-200">Team credits remaining</p>
        <p className="text-3xl font-semibold tabular-nums">
          {balance.remainingCredits.toLocaleString('en-US')}
          {balance.planCredits != null && <span className="text-base text-ink-300"> / {balance.planCredits.toLocaleString('en-US')}</span>}
        </p>
      </>}
      <p className="text-sm text-ink-300">Firecrawl is connected. You can close this tab.</p>
    </div>
  );

  return (
    <form className="space-y-4 p-5 sm:p-6" method="post" autoComplete="off"
      onSubmit={event => { event.preventDefault(); begin(); }}>
      <label className="block font-semibold" htmlFor="pair-key">Firecrawl API key</label>
      <input ref={field} id="pair-key" type="password" autoComplete="off" autoCorrect="off" autoCapitalize="none"
        spellCheck={false} disabled={!id || phase !== 'idle'} required placeholder="Paste your key here" aria-describedby="pair-help pair-notice"
        className="block min-h-12 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-950 px-4 py-3 text-base focus:border-signal-400 focus:outline-none focus:ring-1 focus:ring-signal-400" />
      <p id="pair-help" aria-live="polite" className="text-sm leading-relaxed text-ink-200">
        {phase === 'waiting' ? 'Waiting for approval. Keep this tab open. Return here after approval to finish automatically.'
          : 'Tap Verify and save key to send your key automatically once this browser is approved. Studio checks team credits and stores your key encrypted.'}
      </p>
      {phase !== 'waiting' && <button type="submit" disabled={!id || phase !== 'idle'} className="btn-primary min-h-12 w-full disabled:opacity-60">
        {phase === 'saving' ? 'Verifying…' : phase === 'closed' ? 'Setup closed' : 'Verify and save key'}
      </button>}
      <p id="pair-notice" role="status" className="text-sm leading-relaxed text-orange-300 empty:hidden">{notice}</p>
      {phase !== 'closed' && <div className="space-y-3 border-t border-ink-700 pt-4">
        <h2 className="font-semibold">Public pairing ID</h2>
        <output aria-label="Public pairing ID" className="block select-all rounded-xl border border-signal-400/30 bg-ink-950 py-3 text-center font-mono text-lg font-semibold tracking-wide text-signal-400">
          {id || (notice ? 'ID unavailable' : 'Preparing…')}
        </output>
        <p className="text-sm leading-relaxed text-ink-200">
          Send <strong>only this ID</strong> in your ChatGPT conversation for approval. Never send your key in chat.
        </p>
        {phase === 'waiting' && <>
          <button type="button" className="btn-secondary min-h-12 w-full" onClick={copyId}>
            {copyStatus || 'Copy ID'}
          </button>
          <p className="text-center text-xs text-ink-300">Copying the ID replaces your clipboard contents.</p>
          <button type="button" className="min-h-11 w-full text-sm text-ink-200"
            onClick={() => { if (stop.current) { stop.current(); fail('Waiting stopped. Tap Verify and save key to retry.'); } }}>
            Stop waiting
          </button>
        </>}
      </div>}
    </form>
  );
}
