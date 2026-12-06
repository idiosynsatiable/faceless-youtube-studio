'use client';

import { useEffect, useState } from 'react';

type RenderOutput = {
  profile: string;
  width: number;
  height: number;
  durationSeconds: number;
  downloadUrl: string | null;
};
type ActiveRender = { jobId: string; projectId: string; title: string };
type RenderHistoryItem = ActiveRender & { completedAt: string; outputs: RenderOutput[] };
type JobPayload = {
  status?: string;
  error?: string;
  detail?: string;
  outcome?: { status: string; outputs: RenderOutput[]; errorMessage?: string; log?: string[] };
};

const HISTORY_KEY = 'faceless_studio_render_history_v1';
const WORKSPACE_KEY = 'faceless_studio_workspace_id_v1';
const ACTIVE_KEY = 'faceless_studio_active_render_v1';
const DEFAULT_TITLE = 'Untitled faceless video';
const fieldClass = 'rounded-lg border border-ink-800 bg-ink-950 px-3 py-2 outline-none focus:border-signal-500';

function id(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function rememberCompleted(render: ActiveRender, outputs: RenderOutput[]) {
  let history: RenderHistoryItem[] = [];
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (Array.isArray(stored)) history = stored;
  } catch {
    // Replace an unreadable local history entry on the next successful render.
  }
  const entry = { ...render, outputs, completedAt: new Date().toISOString() };
  localStorage.setItem(HISTORY_KEY, JSON.stringify([entry, ...history.filter((item) => item.jobId !== render.jobId)].slice(0, 30)));
}

export default function VideoMaker() {
  const [workspaceId, setWorkspaceId] = useState('');
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [script, setScript] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(8);
  const [shortsCount, setShortsCount] = useState(1);
  const [shortDuration, setShortDuration] = useState(30);
  const [storyboardScenes, setStoryboardScenes] = useState(8);
  const [style, setStyle] = useState('cinematic-clean');
  const [files, setFiles] = useState<File[]>([]);
  const [active, setActive] = useState<ActiveRender>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('idle');
  const [outcome, setOutcome] = useState<JobPayload['outcome']>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const workspace = localStorage.getItem(WORKSPACE_KEY) || id('ws');
    localStorage.setItem(WORKSPACE_KEY, workspace);
    setWorkspaceId(workspace);
    try {
      const stored = JSON.parse(localStorage.getItem(ACTIVE_KEY) || 'null') as ActiveRender | null;
      if (stored?.jobId) {
        setTitle(stored.title);
        setStatus('queued');
        setActive(stored);
        setBusy(true);
      }
    } catch {
      localStorage.removeItem(ACTIVE_KEY);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    function finish() {
      localStorage.removeItem(ACTIVE_KEY);
      setBusy(false);
      setActive(undefined);
    }

    async function poll(render: ActiveRender) {
      try {
        const response = await fetch(`/api/render/jobs/${encodeURIComponent(render.jobId)}`, {
          cache: 'no-store', signal: controller.signal
        });
        const data = (await response.json()) as JobPayload;
        if (controller.signal.aborted) return;
        if (response.status === 404) {
          setStatus('failed');
          setError('This render is no longer in the queue. Start a new render.');
          finish();
          return;
        }
        if (!response.ok) throw new Error('The render queue is temporarily unreachable. Retrying…');
        const nextStatus = data.outcome?.status || data.status || 'queued';
        setError(undefined);
        setStatus(nextStatus);
        setOutcome(data.outcome);
        if (nextStatus === 'completed' && data.outcome) {
          rememberCompleted(render, data.outcome.outputs);
          finish();
          return;
        }
        if (nextStatus === 'failed' || nextStatus === 'rejected') {
          setError(data.outcome?.errorMessage || 'The worker could not complete this render.');
          finish();
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
        setError('The render queue is temporarily unreachable. Retrying…');
      }
      retry = setTimeout(() => void poll(render), 2000);
    }

    void poll(active);
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [active]);

  async function startRender(event: React.FormEvent) {
    event.preventDefault();
    setError(undefined);
    const cleanScript = script.trim();
    const hasVisual = files.some((file) => /\.(mp4|mov|webm|mkv|jpg|jpeg|png|webp)$/i.test(file.name));
    if (title.trim().length < 2) return setError('Enter a video title.');
    if (cleanScript && cleanScript.length < 8) return setError('Add at least eight characters of narration.');
    if (!cleanScript && !hasVisual) return setError('Enter a script or add at least one video or still image.');

    const nextProject = id('project');
    setOutcome(undefined);
    setBusy(true);
    try {
      for (const [index, file] of files.entries()) {
        setStatus(`Uploading ${index + 1} of ${files.length}`);
        const form = new FormData();
        form.set('userId', workspaceId);
        form.set('projectId', nextProject);
        form.set('file', file);
        const response = await fetch('/api/assets/upload', { method: 'POST', body: form });
        if (response.status === 413) throw new Error(`${file.name} exceeds the 100 MB upload limit.`);
        const body = await response.json() as { ok?: boolean; error?: string; detail?: string };
        if (!response.ok || !body.ok) throw new Error(`${file.name} · ${body.detail || body.error || 'Upload failed.'}`);
      }
      setStatus('queueing');
      const response = await fetch('/api/render/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: workspaceId, projectId: nextProject, title: title.trim(),
          script: cleanScript || undefined, durationMinutes, shortsCount,
          shortDurationSeconds: shortDuration, storyboardScenes, style
        })
      });
      const data = await response.json() as { job?: { id: string; status: string }; error?: string; detail?: string };
      if (!response.ok || !data.job) throw new Error(data.detail || data.error || 'Could not queue render.');
      const render = { jobId: data.job.id, projectId: nextProject, title: title.trim() };
      localStorage.setItem(ACTIVE_KEY, JSON.stringify(render));
      setActive(render);
      setStatus(data.job.status);
    } catch (err) {
      setBusy(false);
      setStatus('failed');
      setError(err instanceof Error ? err.message : 'Render request failed.');
    }
  }

  function resetProject(form: HTMLFormElement | null) {
    form?.reset();
    setFiles([]);
    setScript('');
    setTitle(DEFAULT_TITLE);
    setDurationMinutes(8);
    setStoryboardScenes(8);
    setShortsCount(1);
    setShortDuration(30);
    setStyle('cinematic-clean');
    setStatus('idle');
    setOutcome(undefined);
    setError(undefined);
  }

  const master = outcome?.outputs.find((output) => output.profile === 'YouTube long-form 16:9');
  return (
    <section className="grid gap-6 xl:grid-cols-[1.15fr_0.85fr]">
      <form className="card flex min-w-0 flex-col gap-5" onSubmit={startRender}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold">Video setup</h2>
          <button className="tag hover:border-signal-500 disabled:opacity-50" disabled={busy} onClick={(event) => resetProject(event.currentTarget.form)} type="button">New video</button>
        </div>

        <fieldset className="grid gap-5 disabled:opacity-70" disabled={busy}>
          <label className="grid gap-2 text-sm">
            <span className="font-medium">Video title</span>
            <input className={fieldClass} required minLength={2} maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>

          <label className="grid gap-2 text-sm">
            <span className="font-medium">Narration script <span className="font-normal text-ink-300">· optional with footage</span></span>
            <textarea className={fieldClass} rows={7} maxLength={5000} placeholder="Paste what the narrator should say." value={script} onChange={(event) => setScript(event.target.value)} />
            <span className="text-xs text-ink-300">English synthetic voice, approximate captions, and title cards. Add your own footage or stills to use them in place of the cards.</span>
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            {script.trim() ? (
              <label className="grid gap-2 text-xs text-ink-300">Title card style
                <select className={fieldClass} value={style} onChange={(event) => setStyle(event.target.value)}>
                  <option value="cinematic-clean">Cinematic clean</option>
                  <option value="cinematic">Cinematic</option>
                  <option value="punchy">Punchy</option>
                  <option value="documentary">Documentary</option>
                </select>
              </label>
            ) : (
              <label className="grid gap-2 text-xs text-ink-300">Target minutes
                <input className={fieldClass} type="number" required min={1} max={60} step="0.5" value={durationMinutes} onChange={(event) => setDurationMinutes(Number(event.target.value))} />
              </label>
            )}
            <label className="grid gap-2 text-xs text-ink-300">{script.trim() ? 'Maximum scenes' : 'Storyboard scenes'}
              <input className={fieldClass} type="number" required min={1} max={40} value={storyboardScenes} onChange={(event) => setStoryboardScenes(Number(event.target.value))} />
            </label>
            <label className="grid gap-2 text-xs text-ink-300">Maximum Shorts
              <input className={fieldClass} type="number" required min={0} max={10} value={shortsCount} onChange={(event) => setShortsCount(Number(event.target.value))} />
            </label>
            {shortsCount > 0 && (
              <label className="grid gap-2 text-xs text-ink-300">Shorts length
                <select className={fieldClass} value={shortDuration} onChange={(event) => setShortDuration(Number(event.target.value))}>
                  {[15, 30, 45, 60].map((seconds) => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
                </select>
              </label>
            )}
          </div>

          <label className="grid cursor-pointer gap-2 rounded-xl border border-dashed border-ink-700 p-4 hover:border-signal-500">
            <span className="text-sm font-medium">Production assets {files.length ? `· ${files.length} selected` : ''}</span>
            <span className="text-xs text-ink-300">Video, stills, audio, SRT, and VTT · 100 MB per file. Use “music” in the filename for a music bed. A script supplies its own narration and captions.</span>
            <input className="max-w-full text-sm" type="file" multiple accept=".mp4,.mov,.webm,.mkv,.jpg,.jpeg,.png,.webp,.mp3,.wav,.m4a,.aac,.flac,.srt,.vtt" onChange={(event) => setFiles(Array.from(event.target.files || []))} />
          </label>
        </fieldset>

        <button className="rounded-lg bg-signal-500 px-5 py-3 font-semibold text-ink-950 disabled:cursor-not-allowed disabled:opacity-50" disabled={busy || !workspaceId} type="submit">
          {busy ? 'Rendering in progress' : 'Render video'}
        </button>
        {error && <p role="alert" className="rounded-lg border border-red-800 bg-red-950/30 p-3 text-sm text-red-200">{error}</p>}
      </form>

      <div className="card flex min-w-0 flex-col gap-4">
        <div>
          <h2 className="text-xl font-semibold">Exports</h2>
          <p className="mt-1 text-sm capitalize text-ink-300" aria-live="polite">{status === 'idle' ? 'Ready when you are' : status}</p>
        </div>
        {master?.downloadUrl && (
          <video className="aspect-video w-full rounded-lg bg-ink-950" src={`${master.downloadUrl}&preview=1`} aria-label="Rendered video preview" controls playsInline preload="metadata" />
        )}
        {outcome?.outputs && outcome.outputs.length > 0 && (
          <div className="grid gap-2">
            {outcome.outputs.map((output) => (
              <div key={output.profile} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-800 p-3">
                <div>
                  <p className="text-sm font-semibold">{output.profile}</p>
                  {output.width > 0 && <p className="text-xs text-ink-300">{output.width} × {output.height}{output.durationSeconds > 0 && ` · ${Math.ceil(output.durationSeconds)} s`}</p>}
                </div>
                {output.downloadUrl && <a className="tag hover:border-signal-500" href={output.downloadUrl} download>Download</a>}
              </div>
            ))}
          </div>
        )}
        {!outcome && <p className="text-sm text-ink-300">Preview and download the finished video, Shorts, thumbnail, and caption track here.</p>}
        {outcome?.log && outcome.log.length > 0 && (status === 'failed' || status === 'rejected') && (
          <details className="text-xs text-ink-300">
            <summary className="cursor-pointer">Worker log</summary>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-ink-950 p-3">{outcome.log.join('\n')}</pre>
          </details>
        )}
      </div>
    </section>
  );
}
