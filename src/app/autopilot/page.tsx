import AppShell from '@/components/AppShell';
import { readProductionActivity } from '@/autonomy/production-state';
import { DEFAULT_INTERESTS, LANES } from '@/autonomy/editorial';
import { loadConfig } from '@/lib/config';
import { outputDownloadUrl } from '@/lib/render-downloads';

export const dynamic = 'force-dynamic';

export default async function AutopilotPage() {
  const config = loadConfig();
  const activity = await readProductionActivity(config.redisUrl).catch(() => null);
  const enabled = config.autonomy.enabled && config.production.outputMode === 'render';
  const missing = [
    !config.production.firecrawlKey && 'Firecrawl',
    !config.ai.enabled && 'OpenAI',
    !config.redisUrl && 'Redis'
  ].filter(Boolean);
  const cycle = activity?.latest;
  return (
    <AppShell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">Autonomous production</h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-300">Firecrawl research, original visuals, and a finished long-form video with Shorts and sources.</p>
        </div>
        <a className="tag hover:border-signal-500" href="/autopilot">Refresh activity</a>
      </header>
      <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
        <section className="card space-y-3" aria-label="Production status">
          <h2 className="text-lg font-semibold">Production status</h2>
          <p className="text-sm text-ink-300">{enabled
            ? (missing.length ? `Waiting for ${missing.join(', ')} configuration.` : `Checks every ${config.autonomy.intervalMinutes} minutes.`)
            : config.autonomy.enabled ? 'Legacy publishing controller selected.' : 'Production is disabled in the server settings.'}</p>
          {activity === null && <p className="text-sm text-red-200">Production activity is temporarily unavailable.</p>}
          {cycle && <p className="border-t border-ink-800 pt-3 text-sm">
            <span className="font-semibold capitalize">{cycle.status}</span>
            {cycle.topic ? ` · ${cycle.topic}` : ''}
            {cycle.reason && <span className="mt-1 block text-ink-300">{cycle.reason}</span>}
            <time dateTime={cycle.at} className="mt-1 block text-xs text-ink-300">{cycle.at.slice(0, 16).replace('T', ' ')} UTC</time>
          </p>}
        </section>
        <section className="card space-y-3" aria-label="Editorial coverage">
          <h2 className="text-lg font-semibold">Editorial coverage</h2>
          <ul className="flex flex-wrap gap-2">{Object.values(LANES).map(({ label }) => <li className="tag" key={label}>{label}</li>)}</ul>
          <p className="text-sm text-ink-300">{config.production.interests || DEFAULT_INTERESTS.join(' · ')}</p>
          <p className="text-xs text-ink-300">{config.production.youtubeDataKey ? 'Official YouTube popularity signals enabled.' : 'Discovery uses public web and news coverage.'}</p>
        </section>
      </div>
      <section className="grid gap-3" aria-labelledby="episodes">
        <h2 className="text-xl font-semibold" id="episodes">Episodes</h2>
        {activity?.episodes.length === 0 && <p className="text-sm text-ink-300">Episodes appear here after a topic clears research and editorial review.</p>}
        {activity?.episodes.map((episode) => {
          const outputs = episode.outputs.flatMap((file) => {
            const href = outputDownloadUrl(file.absolutePath);
            return href ? [{ ...file, href }] : [];
          });
          const master = outputs.find((file) => file.profile === 'YouTube long-form 16:9');
          return <article className="card grid min-w-0 gap-3 lg:grid-cols-[1fr_300px]" key={episode.jobId}>
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap gap-2 text-xs text-ink-300">
                <span>{LANES[episode.lane].label}</span>
                <span>·</span><span className="capitalize">{episode.status}</span>
                <span>·</span><span>Editorial score {episode.score}/100</span>
              </div>
              <h3 className="text-lg font-semibold">{episode.title}</h3>
              {episode.audience !== 'general' && <p className="text-sm text-ink-300">Audience label needs review before a YouTube upload.</p>}
              {episode.error && <p className="text-sm text-red-200">{episode.error}</p>}
              <details className="text-sm text-ink-300">
                <summary className="cursor-pointer">{episode.sources.length} sources</summary>
                <ul className="mt-2 grid gap-1">{episode.sources.map((source) => (
                  <li key={source.id}><a className="break-words underline" href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>
                ))}</ul>
              </details>
              <div className="flex flex-wrap gap-2">{outputs.map((file) => <a className="tag hover:border-signal-500" href={file.href} key={file.href} download>{file.profile}</a>)}</div>
            </div>
            {master && <video className="aspect-video w-full rounded-lg bg-ink-950" aria-label={`Preview ${episode.title}`} src={`${master.href}&preview=1`} controls playsInline preload="metadata" />}
          </article>;
        })}
      </section>
    </AppShell>
  );
}
