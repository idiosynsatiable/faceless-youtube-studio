import AppShell from '@/components/AppShell';
import YouTubeConnectionPanel from '@/components/YouTubeConnectionPanel';
import LocalTime from '@/components/LocalTime';
import { readProductionActivity } from '@/autonomy/production-state';
import TopicBrowser from '@/components/TopicBrowser';
import { focusFor, TOPICS } from '@/autonomy/topic-guide';
import { LANES } from '@/autonomy/editorial';
import { firecrawlStatus } from '@/lib/firecrawl-connection';
import { loadConfig } from '@/lib/config';
import { outputDownloadUrl } from '@/lib/render-downloads';
import { profileForUpload, uploadAsset, uploadReviewPath } from '@/lib/autopilot-upload-input';

export const dynamic = 'force-dynamic';

const RESEARCH_STATUS = {
  insufficient_publications: 'Needs independent sources',
  insufficient_claim_support: 'Needs stronger claim support',
  editorial_review: 'Needs editorial revision',
  provider_unavailable: 'Research provider temporarily unavailable'
} as const;

export default async function AutopilotPage() {
  const config = loadConfig();
  const activity = await readProductionActivity(config.redisUrl).catch(() => null);
  const enabled = config.autonomy.enabled && config.production.outputMode === 'render';
  const researchAccount = await firecrawlStatus();
  const needsResearchAccount = ['none','unavailable'].includes(researchAccount.kind);
  const missing = [
    needsResearchAccount && 'Firecrawl',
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
          <a className="inline-flex items-center text-sm font-medium text-signal-400" href="/settings/firecrawl">
            {needsResearchAccount ? 'Connect Firecrawl' : 'Manage Firecrawl'} →
          </a>
          {activity === null && <p className="text-sm text-red-200">Production activity is temporarily unavailable.</p>}
          {cycle && <p className="border-t border-ink-800 pt-3 text-sm">
            <span className="font-semibold capitalize">{cycle.status}</span>
            {cycle.topic ? ` · ${cycle.topic}` : ''}
            {cycle.reason && <span className="mt-1 block text-ink-300">{cycle.reason}</span>}
            <span className="mt-1 block text-xs text-ink-300"><LocalTime dateTime={cycle.at} /></span>
          </p>}
        </section>
        <section className="card space-y-3" aria-label="Editorial coverage">
          <h2 className="text-lg font-semibold">Editorial coverage</h2>
          <ul className="flex flex-wrap gap-2">{Object.values(LANES).map(({ label }) => <li className="tag" key={label}>{label}</li>)}</ul>
          <p className="text-sm text-ink-300">Each research pass explores one of {TOPICS.length} starting points and a separate open-ended question. Gold and geology get one dedicated search every ten passes.</p>
          {config.production.interests && <p className="text-xs text-ink-300">{config.production.interests}</p>}
          <a className="inline-flex text-sm font-semibold text-signal-400" href="#research-topics">Explore topics or search any era →</a>
          <p className="text-xs text-ink-300">{config.production.youtubeDataKey ? 'Official YouTube popularity signals enabled.' : 'Discovery uses public web and news coverage.'}</p>
        </section>
      </div>
      <TopicBrowser nextId={focusFor(activity?.discoveryIndex ?? 0).id} />
      <YouTubeConnectionPanel destination="autopilot" />
      <section className="grid gap-3" aria-labelledby="research-queue">
        <h2 className="text-xl font-semibold" id="research-queue">Research queue</h2>
        <p className="text-sm text-ink-300">Episodes need at least {config.autonomy.minSourceCount} publisher domains and 3 distinct supported claims in the final scenes to render.</p>
        {activity?.research.length === 0 && <p className="text-sm text-ink-300">Topics awaiting additional sources or editorial review will appear here.</p>}
        {activity?.research.map((item) => (
          <article className="card grid min-w-0 gap-3 md:grid-cols-[1fr_auto]" key={item.topic}>
            <div className="min-w-0 space-y-2">
              <p className="text-xs text-ink-300">{LANES[item.lane].label} · {RESEARCH_STATUS[item.issue]}</p>
              <h3 className="break-words text-lg font-semibold">{item.topic}</h3>
              <p className="break-words text-sm text-ink-300">{item.angle}</p>
              {item.sources.length > 0 && (
                <details className="text-sm text-ink-300">
                  <summary className="cursor-pointer">Sources found ({item.sources.length})</summary>
                  <ul className="mt-2 grid gap-1">
                    {item.sources.map((source) => (
                      <li key={source.url}><a className="break-words underline" href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
            <div className="space-y-1 text-sm text-ink-300 md:text-right">
              <p>Publishers found {item.progress.publishers} · Cited {item.progress.citedPublishers}</p>
              <p>Supported claims {item.progress.supportedClaims} · {item.attempts} research {item.attempts === 1 ? 'pass' : 'passes'}</p>
              {item.nextCheckAt
                ? <p>Eligible to retry <LocalTime dateTime={item.nextCheckAt} /></p>
                : <p>Automatic passes complete</p>}
              <p className="text-xs">Last checked <LocalTime dateTime={item.lastCheckedAt} /></p>
            </div>
          </article>
        ))}
      </section>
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
                <span>·</span><span>Opportunity score {episode.score}/100</span>
              </div>
              <h3 className="text-lg font-semibold">{episode.title}</h3>
              {episode.editorial && <p className="text-xs text-ink-300">{episode.editorial.sections} sections fact-checked{episode.editorial.revised && ' · Revised after review'}</p>}
              {episode.quality?.passed && <p className="text-xs text-ink-300">Export checks passed</p>}
              {episode.audience !== 'general' && <p className="text-sm text-ink-300">Audience label needs review before a YouTube upload.</p>}
              {episode.error && <p className="text-sm text-red-200">{episode.error}</p>}
              <details className="text-sm text-ink-300">
                <summary className="cursor-pointer">{episode.sources.length} sources</summary>
                <ul className="mt-2 grid gap-1">{episode.sources.map((source) => (
                  <li key={source.id}><a className="break-words underline" href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>
                ))}</ul>
              </details>
              {episode.coverage && <details className="rounded-lg border border-ink-800 p-3 text-sm">
                <summary className="cursor-pointer">Scene evidence · {episode.coverage.claimCount} claims · {episode.coverage.publisherCount} publisher domains</summary>
                <ol className="mt-3 grid gap-2">{episode.coverage.rows.map(row =>
                  <li key={row.scene} className="break-words">Scene {row.scene} · {row.claimIds.join(', ')}
                    <div className="text-xs text-ink-300">{row.publishers.join(' · ')}</div>
                  </li>)}</ol>
                <p className="mt-2 text-xs">Match claim IDs with the production notes. Domain counts cannot establish editorial independence.</p>
              </details>}
              <div className="flex flex-wrap gap-2">{outputs.map((file) => <a className="tag hover:border-signal-500" href={file.href} key={file.href} download>{file.profile}</a>)}</div>
              {episode.quality?.passed && outputs.some((file) => file.profile === 'Production notes') && (
                <div className="flex flex-wrap gap-2" aria-label="Review a private YouTube upload">
                  {uploadAsset.options.filter((asset) => outputs.some((file) => file.profile === profileForUpload(asset))).map((asset) => (
                    <a className="tag hover:border-signal-500" href={uploadReviewPath(episode.jobId, asset)} key={asset}>
                      Review upload · {asset === 'master' ? 'Long-form' : 'Short ' + asset.slice(-1)}
                    </a>
                  ))}
                </div>
              )}
            </div>
            {master && <video className="aspect-video w-full rounded-lg bg-ink-950" aria-label={`Preview ${episode.title}`} src={`${master.href}&preview=1`} controls playsInline preload="metadata" />}
          </article>;
        })}
      </section>
    </AppShell>
  );
}
