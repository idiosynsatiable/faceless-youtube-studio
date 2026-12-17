'use client';

import { useRef, useState } from 'react';

const messages = {
  invalid:'Check the project key and its model access, then try again.',
  denied:'This browser is not approved or the approval expired. Check pairing again.',
  unavailable:'The key could not be verified. Check status before trying again.'
};
export default function OpenAISetup() {
  const [view, setView] = useState<'start' | 'waiting' | 'ready' | 'saved' | 'occupied'>('start');
  const [id,setId] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  async function run(action:'check'|'save') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    const body = JSON.stringify(action==='save' ? {action,key:field.current?.value.trim()} : {action});
    if(field.current) field.current.value = '';
    try {
      const result = await fetch('/api/openai/pair',{method:'POST',mode:'same-origin',credentials:'same-origin',
        redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(22000)});
      const data = await result.json();
      if(data.ok === true && result.ok && ['waiting','ready','occupied','saved'].includes(data.state)) {
        setId(data.state==='waiting' ? data.id : '');
        setView(data.state);
      } else if(data.error==='occupied') setView('occupied');
      else setError(Object.hasOwn(messages,data.error) ? messages[data.error as keyof typeof messages] : messages.unavailable);
    } catch { setError(messages.unavailable); } finally { lock.current=false;setBusy(false); }
  }
  if(view==='saved') return <p role="status">OpenAI verified the key. Faceless saved it encrypted. Restart the service to load it.</p>;
  if(view==='occupied') return <p role="status">A key is already configured. No changes were made.</p>;
  return <div className="space-y-4 text-sm text-ink-200">
    {view==='start' && <p>Begin a one-time connection for this browser. Only the Railway operator can approve it.</p>}
    {view==='waiting' && <>
      <p>The Railway operator must approve this exact pairing ID. Keep this tab open.</p>
      <code className="block break-all rounded-xl bg-ink-950 p-3 text-signal-400">{id}</code>
    </>}
    {view==='ready' && <>
      <p>This browser is approved for one new key. Faceless checks it with OpenAI and stores it encrypted on Railway.</p>
      <label className="block">OpenAI project key
        <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} ref={field}
          className="mt-2 block h-12 w-full rounded-xl border border-ink-700 bg-ink-950 px-3 text-base" />
      </label>
      <button type="button" className="btn-primary min-h-12 w-full" disabled={busy} onClick={()=>void run('save')}>Verify and save</button>
    </>}
    {error && <p role="alert" className="text-orange-300">{error}</p>}
    <button type="button" className={(view==='ready'?'btn-secondary':'btn-primary')+' min-h-12 w-full'}
      disabled={busy} onClick={()=>void run('check')}>{busy?'Checking…':view==='start'?'Pair this browser':'Check pairing'}</button>
    <p className="text-xs text-ink-300">Never post API keys in chat or screenshots.</p>
  </div>;
}
