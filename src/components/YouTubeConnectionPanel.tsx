import YouTubeClientImport from './YouTubeClientImport';
import LocalTime from '@/components/LocalTime';
import { loadConfig } from '@/lib/config';
import { readYouTubeConnection } from '@/lib/youtube-connection';

export default async function YouTubeConnectionPanel({ destination }: { destination: 'autopilot' | 'uploads' }) {
  const config = loadConfig();
  const account = await readYouTubeConnection(config);
  const canImport = account.status === 'setup' && account.missing.length === 1 &&
    !config.youtube.clientId && !config.youtube.clientSecret && !!config.redisUrl;
  const connectUrl = '/api/youtube/oauth?connect=1&returnTo=' + destination;
  const pinned = config.autonomy.targetChannelId;
  const channel = pinned || (account.status === 'saved' ? account.channelId : '');
  const studioUrl = channel ? 'https://studio.youtube.com/channel/' + encodeURIComponent(channel) + '/content'
    : 'https://studio.youtube.com/';
  return (
    <section className="card min-w-0 space-y-4" aria-label="YouTube channel" id="youtube-channel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">YouTube channel</h2>
        <span className="tag">{account.status === 'saved' ? 'Google authorization saved' :
          account.status === 'unavailable' ? 'Connection unavailable' : 'Google authorization pending'}</span>
      </div>
      <div className="space-y-2 rounded-2xl border border-ink-700 bg-ink-950 px-4 py-3">
        <p className="text-xs font-medium uppercase tracking-widest text-ink-300">{pinned ? 'Locked upload destination' : 'Configured target'}</p>
        <p className="break-all text-lg font-semibold text-ink-50">{config.autonomy.targetHandle}</p>
        {pinned && <>
          <a href={'https://www.youtube.com/channel/' + encodeURIComponent(pinned)} target="_blank" rel="noreferrer"
            className="inline-block break-all font-mono text-sm text-signal-400 underline underline-offset-4">{pinned}</a>
          <p className="text-sm text-ink-300">Faceless checks both the handle and channel ID before uploading. Choosing another channel in Google will stop the upload.</p>
        </>}
        {config.production.outputMode === 'render' && <p className="text-sm text-ink-200">Automatic publishing is off. Reviewed uploads from Autopilot are private.</p>}
      </div>
      {account.status === 'saved' && (
        <p className="text-sm">
          {account.name} · Approved through Google <LocalTime dateTime={account.verifiedAt} />
        </p>
      )}
      {account.status === 'setup' && !canImport && <p className="text-sm text-ink-300">Server setup needs {account.missing.join(', ')}.</p>}
      {canImport && (destination === 'uploads' ? <YouTubeClientImport redirectUri={config.youtube.redirectUri} /> :
        <a href="/uploads#youtube-channel" className="btn-primary">Set up YouTube</a>)}
      {account.status === 'unavailable' && <p className="text-sm text-ink-300">Channel storage is unavailable. Check Redis, PostgreSQL and the app migrations.</p>}
      {account.status === 'disconnected' && <p className="text-sm text-ink-300">Choose the configured channel in Google to connect it.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {(account.status === 'saved' || account.status === 'disconnected') && <a className="btn-primary" href={connectUrl}>{account.status === 'saved' ? 'Reconnect YouTube' : 'Connect YouTube'}</a>}
        <a className="tag hover:border-signal-500" href={studioUrl} target="_blank" rel="noreferrer">Open YouTube Studio</a>
      </div>
      {destination === 'autopilot' && <p className="text-xs text-ink-300">Choose Review upload on a finished export to confirm its audience and disclosure settings before sending it privately to YouTube.</p>}
    </section>
  );
}
