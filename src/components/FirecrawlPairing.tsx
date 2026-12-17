'use client';

import { useEffect, useRef, useState } from 'react';

const errors = {
  origin: 'This browser blocked the secure request. Open this Faceless page directly in Chrome and try again.',
  bad_request: 'Paste only the Firecrawl API key, starting with fc-.',
  invalid_key: 'Check that the key is active and you copied all of it.',
  forbidden: 'Check that the Firecrawl key has permission to read usage.',
  limited: 'Too many requests. Wait a minute before trying again.',
  provider: 'Firecrawl could not verify the key. Please try again shortly.',
  unavailable: 'Studio is temporarily unavailable. Check status again in a moment.',
  expired: 'The previous request expired. You can submit your key again.',
};
type Receipt = { state: 'idle' | 'saved' | 'closed' } | { state: 'pending'; id: string; expiresAt: number };
type Reply = ({ ok: true } & Receipt) | { ok: false; error: keyof typeof errors };

async function post(body: { action: 'status' } | { action: 'submit'; key: string }): Promise<Reply> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), body.action === 'submit' ? 25000 : 10000);
  try {
    const response = await fetch('/api/firecrawl/handoff', {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      referrerPolicy: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json() as Reply;
    if (data.ok === false && Object.hasOwn(errors, data.error)) return data;
    if (response.ok && data.ok === true) {
      if (data.state === 'idle' || data.state === 'saved' || data.state === 'closed') return data;
      if (data.state === 'pending' && typeof data.id === 'string' && /^[a-z0-9]{4}(-[a-z0-9]{4}){5}$/i.test(data.id)
        && Number.isSafeInteger(data.expiresAt) && data.expiresAt > 0 && data.expiresAt < 8.64e15) return data;
    }
    throw new Error('Unconfirmed');
  } finally {
    window.clearTimeout(timeout);
  }
}

const status = () => post({ action: 'status' });

export default function FirecrawlPairing() {
  const field = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState<'submit' | 'status' | null>('status');
  const [notice, setNotice] = useState('');
  const [copy, setCopy] = useState('');

  async function request(submit: boolean) {
    if (locked.current || (submit && receipt?.state !== 'idle')) return;
    const key = submit ? field.current?.value.trim() ?? '' : '';
    if (submit && !/^fc-[A-Za-z0-9._~-]{8,512}$/.test(key)) {
      setNotice(errors.bad_request);
      return;
    }
    locked.current = true;
    setBusy(submit ? 'submit' : 'status');
    setNotice('');
    try {
      // A lost response can follow a successful write. Only look up the receipt.
      const result = submit ? await post({ action: 'submit', key }).catch(status) : await status();
      if (!result.ok) {
        if (['expired','invalid_key','forbidden','provider'].includes(result.error)) setReceipt({ state: 'idle' });
        setNotice(errors[result.error]);
        return;
      }
      if (result.state === 'idle') {
        if (receipt?.state === 'pending') {
          // The browser may block the receipt cookie. Preserve the ID from submission.
          setNotice('This browser could not recover your receipt. Use the ID above before it expires.');
          return;
        }
        if (submit) setNotice('No receipt was found. Check your connection before sending again.');
      } else if (field.current) {
        field.current.value = '';
      }
      setReceipt(result);
      setCopy('');
    } catch {
      setNotice('Could not confirm the request. Check status before sending again.');
    } finally {
      locked.current = false;
      setBusy(null);
    }
  }

  useEffect(() => { void request(false); }, []);

  useEffect(() => {
    if (receipt?.state !== 'pending') return;
    const resume = () => { if (document.visibilityState === 'visible') void request(false); };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [receipt]);

  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopy('ID copied');
    } catch {
      setCopy('Press and hold the ID above to copy it manually.');
    }
  }

  if (receipt?.state === 'saved' || receipt?.state === 'closed') return (
    <div role="status" className="space-y-3 p-5 sm:p-6">
      <h2 className="text-lg font-semibold text-signal-400">
        {receipt.state === 'saved' ? 'Key verified and saved' : 'Setup closed'}
      </h2>
      <p className="text-sm text-ink-200">
        {receipt.state === 'saved' ? 'Firecrawl is connected. You can close this tab.'
          : 'Studio already has a connection or setup has closed. You do not need to send the key again.'}
      </p>
    </div>
  );

  return (
    <div className="space-y-4 p-5 sm:p-6">
      {receipt?.state === 'idle' && (
        <form className="space-y-4" method="post" autoComplete="off"
          onSubmit={event => { event.preventDefault(); void request(true); }}>
          <label className="block font-semibold" htmlFor="pair-key">Firecrawl API key</label>
          <input ref={field} id="pair-key" type="password" autoComplete="off" autoCorrect="off" autoCapitalize="none"
            spellCheck={false} disabled={!!busy} required placeholder="Paste your fc- key here" aria-describedby="pair-help pair-notice"
            className="block min-h-12 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-950 px-4 py-3 text-base focus:border-signal-400 focus:outline-none focus:ring-1 focus:ring-signal-400" />
          <p id="pair-help" className="text-sm leading-relaxed text-ink-200">
            Faceless Studio holds your key encrypted for up to 30 minutes while you approve the connection.
            Wait for your pairing ID before leaving this page.
          </p>
          <button type="submit" disabled={!!busy} className="btn-primary min-h-12 w-full disabled:opacity-60">
            {busy === 'submit' ? 'Sending securely…' : 'Send securely'}
          </button>
          <p className="text-center text-xs text-ink-300">Never send your API key in chat.</p>
        </form>
      )}
      {receipt?.state === 'pending' && (
        <section className="space-y-3" aria-label="Awaiting approval">
          <p role="status" className="flex items-center gap-2 text-sm font-semibold text-signal-400">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-signal-400" />
            Key received · Awaiting approval
          </p>
          <h2 className="font-semibold">Public pairing ID</h2>
          <output aria-label="Public pairing ID" className="block select-all rounded-xl border border-signal-400/30 bg-ink-950 py-3 text-center font-mono text-[clamp(12px,3.65vw,16px)] font-semibold text-signal-400">
            {receipt.id}
          </output>
          <button type="button" className="btn-primary min-h-12 w-full" onClick={() => void copyId(receipt.id)}>
            Copy ID
          </button>
          <p className="text-center text-sm text-signal-400 empty:hidden" role="status">{copy}</p>
          <p className="text-sm leading-relaxed text-ink-100">
            Send <strong>only this ID</strong> in your ChatGPT conversation before{' '}
            <time dateTime={new Date(receipt.expiresAt).toISOString()} className="font-semibold">
              {new Date(receipt.expiresAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}
            </time>. Never send the key.
          </p>
          <p className="text-sm leading-relaxed text-ink-300">After copying the ID, you can close this tab. Studio finishes the connection on the server after approval.</p>
        </section>
      )}
      <p id="pair-notice" role="status" className="text-sm leading-relaxed text-orange-300 empty:hidden">{notice}</p>
      {(receipt?.state !== 'idle' || notice) &&
        <button type="button" className="btn-secondary min-h-12 w-full disabled:opacity-60" disabled={!!busy}
          onClick={() => void request(false)}>
          {busy === 'status' ? 'Checking status…' : 'Check status'}
        </button>}
    </div>
  );
}
