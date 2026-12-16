'use client';

import { useRef, useState } from 'react';
import { READING, TOPICS } from '@/autonomy/topic-guide';

const groups = [...new Set(TOPICS.map(topic => topic.group))];
const periods = { all: 'All time', year: 'Past year', month: 'Past month', week: 'Past week' };
type Period = keyof typeof periods;
type Search = ({ id: string } | { query: string }) & { window?: Period; refresh?: boolean };
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 text-base text-ink-50 focus:border-signal-400 focus:outline-none focus:ring-1 focus:ring-signal-400';
const errors = {
  unavailable: 'Research is temporarily unavailable. Try again later.',
  busy: 'A search is already running. Check again in a moment.',
  limited: 'Firecrawl is limiting requests. Wait a moment before trying again.',
  origin: 'Sign in as the owner and open Autopilot on your Studio domain.',
  missing: 'Connect Firecrawl to search for sources.',
  provider: 'Firecrawl could not complete the search. Try again later.',
  invalid: 'Check your search terms or reload the topic list.'
};
type Hit = { url: string; title: string; publisher: string };
type Result = { ok: true; hits: Hit[]; cached: boolean } | { ok: false; error: keyof typeof errors };

function searchText(value: string) {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f’']/g, '')
    .replace(/[\s-]+/g, ' ').replace(/\bannunaki\b/g, 'anunnaki').replace(/\bcriptid/g, 'cryptid').trim();
}

function safeSource(hit: Hit) {
  if (!hit || typeof hit.url !== 'string' || typeof hit.title !== 'string' || typeof hit.publisher !== 'string') return false;
  try {
    const url = new URL(hit.url);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !/\.(internal|local|test|example|invalid)$/i.test(url.hostname);
  } catch { return false; }
}

async function findSources(search: Search): Promise<Result> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch('/api/research/topic', {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      cache: 'no-store', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(search)
    });
    if (response.status === 401) return { ok: false, error: 'origin' };
    const data = await response.json() as Result;
    if (response.ok && data?.ok === true && Array.isArray(data.hits) && typeof data.cached === 'boolean') {
      return { ok: true, cached: data.cached, hits: data.hits.filter(safeSource) };
    }
    if (data?.ok === false && typeof data.error === 'string' && Object.hasOwn(errors, data.error)) return data;
  } catch {
    // A lost response can follow a billable search. Never retry it automatically.
  } finally {
    window.clearTimeout(timer);
  }
  return { ok: false, error: 'unavailable' };
}

export default function TopicBrowser({ nextId }: { nextId: string }) {
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState('');
  const [period, setPeriod] = useState<Period>('all');
  const [filter, setFilter] = useState('');
  const [group, setGroup] = useState('');
  const [choice, setChoice] = useState('');
  const [pending, setPending] = useState<{ key: string; refresh: boolean } | null>(null);
  const locked = useRef(false);
  const [results, setResults] = useState(new Map<string, Result>());
  const next = TOPICS.find(topic => topic.id === nextId);
  const terms = searchText(filter).split(' ');
  const matches = TOPICS.filter(topic => {
    if (group && topic.group !== group) return false;
    const text = searchText([topic.label, topic.group, topic.pitch, topic.approach, topic.query].join(' '));
    return terms.every(term => text.includes(term));
  });
  const active = matches.find(topic => topic.id === (choice || nextId)) ?? matches[0];
  const query = custom ? draft.normalize('NFC').trim().replace(/\s+/g, ' ') : active?.query ?? '';
  const invalid = custom && (draft.length > 300 || query.length > 300 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(draft));
  const key = JSON.stringify([custom ? null : active?.id, query, period]);
  const result = results.get(key);
  const disabled = !query || invalid || !!pending;

  function reset() {
    setCustom(false);
    setPeriod('all');
    setFilter('');
    setGroup('');
    setChoice('');
  }

  function customize(value: string) {
    setDraft(value.slice(0, 300));
    setCustom(true);
  }

  async function run(refresh: boolean) {
    if (disabled || locked.current || (!custom && !active)) return;
    const request: Search = custom ? { query } : { id: active.id };
    if (period !== 'all') request.window = period;
    if (refresh) request.refresh = true;
    locked.current = true;
    setPending({ key, refresh });
    try {
      const reply = await findSources(request);
      setResults(previous => new Map(previous).set(key, reply));
    } finally {
      locked.current = false;
      setPending(null);
    }
  }

  return (
    <section id="research-topics" aria-labelledby="topics-heading" className="card min-w-0 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="topics-heading" className="text-xl font-semibold">Research topics</h2>
        <span role="status" className="text-sm tabular-nums text-ink-300">{custom ? TOPICS.length + ' saved topics' : matches.length + ' of ' + TOPICS.length + ' topics'}</span>
      </header>
      {next && <button type="button" className="min-h-11 break-words text-left text-sm text-ink-300 hover:underline"
        onClick={reset} title="Show next focus and clear filters">
        Next focus · <span className="font-medium text-signal-400">{next.label} →</span>
      </button>}
      <div role="group" aria-label="Search mode" className="grid grid-cols-2 gap-2 sm:max-w-md">
        <button type="button" aria-pressed={!custom} onClick={() => setCustom(false)}
          className={custom ? 'btn-secondary min-h-11' : 'btn-primary min-h-11'}>Saved topics</button>
        <button type="button" aria-pressed={custom} onClick={() => setCustom(true)}
          className={custom ? 'btn-primary min-h-11' : 'btn-secondary min-h-11'}>Custom search</button>
      </div>
      {custom ? (
        <div className="min-w-0 space-y-2 text-sm text-ink-200">
          <label className="block">What would you like to investigate?
            <input type="search" className={field} placeholder="Explore a new idea" value={draft} maxLength={300}
              autoComplete="off" aria-invalid={invalid} aria-describedby="custom-info"
              onChange={event => setDraft(event.currentTarget.value)} />
          </label>
          <div className="flex items-start justify-between gap-3 text-xs text-ink-300" id="custom-info">
            <p>Firecrawl receives your search terms. Leave out personal details and credentials.</p>
            <span className="shrink-0 tabular-nums">{draft.length}/300</span>
          </div>
          {invalid && <p role="alert" className="text-orange-300">Remove hidden characters and keep the search within 300 characters.</p>}
        </div>
      ) : <div className="grid min-w-0 gap-3 text-sm text-ink-200 md:grid-cols-3">
        <label className="min-w-0">Find a topic
          <input type="search" className={field} placeholder="Try gold or sound" value={filter}
            onChange={event => { setFilter(event.currentTarget.value); setChoice(''); }} />
        </label>
        <label className="min-w-0">Category
          <select className={field} value={group} onChange={event => { setGroup(event.currentTarget.value); setChoice(''); }}>
            <option value="">All categories</option>
            {groups.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className="min-w-0">Explore a topic
          <select className={field} value={active?.id ?? ''} disabled={!active}
            onChange={event => setChoice(event.currentTarget.value)}>
            {!active && <option value="">No matching topics</option>}
            {groups.map(name => {
              const topics = matches.filter(topic => topic.group === name);
              return topics.length > 0 && <optgroup key={name} label={name}>
                {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.label}</option>)}
              </optgroup>;
            })}
          </select>
        </label>
      </div>}
      {!custom && !active ? (
        <div className="flex flex-wrap gap-2">
          {filter.trim() && <button type="button" className="btn-primary min-h-11" onClick={() => customize(filter)}>Use these terms in a custom search</button>}
          <button type="button" className="btn-secondary min-h-11" onClick={reset}>Clear filters</button>
        </div>
      ) : (
        <article className="min-w-0 space-y-3 break-words rounded-2xl border border-ink-700 bg-ink-950 p-4 sm:p-5">
          {!custom && active && <div aria-live="polite" className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wider text-signal-400">{active.group} · {active.label}</p>
            <h3 className="text-lg font-semibold leading-snug">{active.pitch}</h3>
            <p className="max-w-3xl text-sm leading-relaxed text-ink-200">{active.approach}</p>
            {READING[active.id]?.length > 0 && <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {READING[active.id].map(([label,url]) =>
                <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="font-medium text-signal-400 hover:underline">{label} ↗</a>)}
            </div>}
            <details className="text-sm text-ink-300">
              <summary className="cursor-pointer py-2">Preview search terms</summary>
              <p>{active.query}</p>
              <button type="button" className="min-h-11 text-signal-400 underline" onClick={() => customize(active.query)}>Edit these terms</button>
            </details>
          </div>}
          <div className="flex flex-col gap-3 text-sm text-ink-200 sm:flex-row sm:items-center">
            <label className="block shrink-0">Publication date
              <select className={field} value={period} onChange={event => setPeriod(event.currentTarget.value as Period)}>
                {Object.entries(periods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <p className="max-w-xl leading-relaxed text-ink-300" id="topic-search-cost">
              Opening this page and browsing topics use no credits. Search reuses matching results for up to 24 hours. New and fresh searches use Firecrawl credits.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button type="button" className="btn-primary min-h-12 disabled:opacity-60"
              aria-describedby="topic-search-cost" disabled={disabled} onClick={() => void run(false)}>
              {pending && !pending.refresh ? 'Searching…' : 'Search Firecrawl'}
            </button>
            <button type="button" className="btn-secondary min-h-12 disabled:opacity-60"
              aria-describedby="topic-search-cost" disabled={disabled} onClick={() => void run(true)}>
              {pending?.refresh ? 'Refreshing…' : 'Fresh search · skip cache'}
            </button>
          </div>
          <div role="status" className="text-sm text-ink-200 empty:hidden">
            {pending ? <p>{pending.key === key ? 'Finding sources…' : 'The previous search is still running.'}</p>
              : result?.ok === false ? <p className="text-orange-300">{errors[result.error]}</p>
              : result?.ok ? <p>{result.cached ? 'From cache' : 'From Firecrawl'} · {periods[period]} · {result.hits.length === 0
                ? 'No usable sources found.' : `${result.hits.length} ${result.hits.length === 1 ? 'source' : 'sources'} to review`}</p>
              : results.size > 0 && query && !invalid && <p>New search terms or date range. Search to find matching sources.</p>}
          </div>
          {result?.ok === false && ['missing', 'limited'].includes(result.error) &&
            <a href="/settings/firecrawl" className="inline-block py-2 text-sm text-signal-400 underline">Manage Firecrawl</a>}
          {result?.ok && result.hits.length > 0 && <ul className="divide-y divide-ink-800">
            {result.hits.map(hit => <li key={hit.url}>
              <a href={hit.url} target="_blank" rel="noopener noreferrer" className="block py-3 text-sm underline-offset-4 hover:underline">
                <span className="block text-xs text-ink-300">{hit.publisher}</span>
                {hit.title} <span aria-hidden="true">↗</span><span className="sr-only"> (opens a new tab)</span>
              </a>
            </li>)}
          </ul>}
        </article>
      )}
    </section>
  );
}
