import LocalTime from '@/components/LocalTime';
import { loadConfig } from '@/lib/config';
import { readYouTubeConnection } from '@/lib/youtube-connection';

export default async function YouTubeConnectionPanel({ destination }: { destination: 'autopilot' | 'uploads' }) {
  const config = loadConfig();
  const account = await readYouTubeConnection(config);
  const connectUrl = '/api/youtube/oauth?connect=1&returnTo=' + destination;
  const studioUrl = account.status === 'saved'
    ? 'https://studio.youtube.com/channel/' + encodeURIComponent(account.channelId)
    : 'https://studio.youtube.com/';
  return (
    <section className="card space-y-3" aria-label="YouTube channel">
      <h2 className="text-lg font-semibold">YouTube channel</h2>
      <p className="text-sm text-ink-300">Configured target {config.autonomy.targetHandle}</p>
      {account.status === 'saved' && (
        <p className="text-sm">
          {account.name} · Approved through Google <LocalTime dateTime={account.verifiedAt} />
        </p>
      )}
      {account.status === 'setup' && <p className="text-sm text-ink-300">Server setup needs {account.missing.join(', ')}.</p>}
      {account.status === 'unavailable' && <p className="text-sm text-ink-300">Channel storage is unavailable. Check PostgreSQL and the app migrations.</p>}
      {account.status === 'disconnected' && <p className="text-sm text-ink-300">Choose the configured channel in Google to connect it.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {(account.status === 'saved' || account.status === 'disconnected') && <a className="btn-primary" href={connectUrl}>{account.status === 'saved' ? 'Reconnect YouTube' : 'Connect YouTube'}</a>}
        <a className="tag hover:border-signal-500" href={studioUrl} target="_blank" rel="noreferrer">Open YouTube Studio</a>
      </div>
      {destination === 'autopilot' && <p className="text-xs text-ink-300">For a first upload, download a finished video below, upload it as Private in YouTube Studio, and check the audience and disclosure settings.</p>}
    </section>
  );
}
