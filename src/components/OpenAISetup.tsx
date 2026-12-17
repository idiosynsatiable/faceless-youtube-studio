'use client';

import { useEffect, useRef, useState } from 'react';

const messages = {
  invalid: 'Use the complete project key from the Save your key window. The tracking ID cannot connect Faceless.',
  denied: 'Approval expired. Check pairing again before entering a key.',
  unavailable: 'Could not confirm the connection. Check pairing before trying to save again.'
};
type View = 'start' | 'waiting' | 'ready' | 'saved' | 'occupied';
const marker = 'faceless:openai:setup-in-progress';

export default function OpenAISetup() {
  const [view, setView] = useState<View>('start');
  const [id, setId] = useState('');
  const [copy, setCopy] = useState('');
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const lock = useRef(false);

  async function run(action: 'check' | 'save') {
    if (lock.current) return;
    const saving = action === 'save';
    if (saving && view !== 'ready') return;
    // A status check must never read, submit or clear a draft.
    const key = saving ? field.current?.value.trim() ?? '' : '';
    if (saving && !/^sk-proj-[A-Za-z0-9_-]{24,512}$/.test(key)) {
      setError(messages.invalid);
      return;
    }
    lock.current = true;
    setBusy(action);
    setError('');
    try {
      const result = await fetch('/api/openai/pair', {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin',
        redirect: 'error', cache: 'no-store', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(saving ? { action, key } : { action }),
        signal: AbortSignal.timeout(22000)
      });
      const data = await result.json();
      const next = result.status === 409 && data.error === 'occupied'
        ? 'occupied' : result.ok && data.ok === true ? data.state : null;
      if (next === 'occupied' || (saving && next === 'saved')) {
        if (field.current) field.current.value = '';
        try { sessionStorage.removeItem(marker); } catch { /* Cookies still work. */ }
        setId('');
        setView(next);
      } else if (!saving && (next === 'ready' || (next === 'waiting' &&
          typeof data.id === 'string' && /^[0-9a-f]{64}$/.test(data.id)))) {
        // Only a flag goes in tab storage. The server verifies the HttpOnly cookie.
        try { sessionStorage.setItem(marker, '1'); } catch { /* Pair manually after reload. */ }
        if (data.id !== id) setCopy('');
        setId(next === 'waiting' ? data.id : '');
        setView(next);
      } else {
        setError(Object.hasOwn(messages, data.error) ? messages[data.error as keyof typeof messages] : messages.unavailable);
      }
    } catch { setError(messages.unavailable); }
    finally { lock.current = false; setBusy(null); }
  }

  useEffect(() => {
    try { if (sessionStorage.getItem(marker) === '1') void run('check'); }
    catch { /* Manual pairing remains available. */ }
  }, []);

  useEffect(() => {
    if (view !== 'waiting') return;
    const resume = () => { if (document.visibilityState === 'visible') void run('check'); };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [view, id]);

  async function copyPairingId() {
    if (view !== 'waiting' || !/^[0-9a-f]{64}$/.test(id)) return;
    try {
      await navigator.clipboard.writeText(id);
      setCopy('Pairing ID copied. Return here after approval.');
    } catch {
      setCopy('Press and hold the ID above, then choose Copy.');
    }
  }

  if (view === 'saved') return <p role="status">OpenAI verified the key. Faceless saved it encrypted. Restart the service to load it.</p>;
  if (view === 'occupied') return <p role="status">A key is already configured. No changes were made.</p>;
  return <div className="space-y-4 text-sm text-ink-200">
    {view === 'start' && <p>Use the same browser for both steps. You can return to this tab while you wait for approval.</p>}
    {view === 'waiting' && <>
      <p className="font-semibold text-ink-50">1 of 2 · Approve this browser</p>
      <p>Send only the pairing ID below to your Railway operator. Wait for approval before creating a new key.</p>
      <code dir="ltr" className="block select-all break-all rounded-xl bg-ink-950 p-3 text-signal-400">{id}</code>
      <button type="button" className="btn-primary min-h-12 w-full" onClick={()=>void copyPairingId()}>Copy pairing ID</button>
      <p role="status">{copy || 'Return to this tab to check for approval.'}</p>
    </>}
    {view === 'ready' && <>
      <p className="font-semibold text-signal-400">2 of 2 · Browser approved</p>
      <p>Use the Copy button in OpenAI’s <strong>Save your key</strong> window. Leave it open until you see confirmation here.</p>
      <details className="rounded-xl border border-ink-700 p-3">
        <summary className="cursor-pointer font-semibold">Only seeing Copy tracking ID?</summary>
        <p className="mt-2">The secret is shown only once. If you have no saved copy, replace the unused key in the Faceless Studio project. Use Restricted permissions with List models (Read), Responses (Write) and Audio (Request). Set 30 days and a $25 monthly limit.</p>
        <a className="mt-3 inline-block text-signal-400 underline" href="https://platform.openai.com/api-keys" rel="noopener noreferrer" target="_blank">Open OpenAI keys in another tab</a>
      </details>
      <label className="block">OpenAI project key
        <input type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          readOnly={busy !== null} ref={field} onChange={()=>setError('')}
          className="mt-2 block h-12 w-full rounded-xl border border-ink-700 bg-ink-950 px-3 text-base" />
      </label>
      <button type="button" className="btn-primary min-h-12 w-full" disabled={!!busy} onClick={()=>void run('save')}>
        {busy === 'save' ? 'Verifying…' : 'Verify and save'}
      </button>
    </>}
    {error && <p role="alert" className="text-orange-300">{error}</p>}
    <button type="button" className={(view === 'start' ? 'btn-primary' : 'btn-secondary')+' min-h-12 w-full'}
      disabled={!!busy} onClick={()=>void run('check')}>{busy === 'check' ? 'Checking…' : view === 'start' ? 'Pair this browser' : 'Check pairing'}</button>
    <p className="text-xs text-ink-300">Never post API keys in chat or screenshots.</p>
  </div>;
}
