import { notFound } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { approvalFor, readDelivery, readReleasedVideo, type Delivery } from '@/autonomy/private-delivery';
import { productionRedis } from '@/autonomy/production-state';
import { uploadSelection } from '@/lib/autopilot-upload-input';
import { config } from '@/lib/config';
import { outputDownloadUrl } from '@/lib/render-downloads';
import { readYouTubeConnection } from '@/lib/youtube-connection';

export const dynamic = 'force-dynamic';

const deliveryLabel: Record<Delivery['state'], string> = {
  queued: 'Private upload queued.',
  sending: 'Sending to YouTube.',
  retryable: 'Upload needs attention before retrying.',
  needs_review: 'Check YouTube Studio for the upload result.',
  uploaded: 'YouTube accepted the private upload. Check processing in YouTube Studio.'
};

export default async function UploadReview({ params }: { params: Promise<{ renderId: string; asset: string }> }) {
  const selection = uploadSelection.safeParse(await params);
  if (!selection.success || !config.redisUrl) notFound();
  const { renderId, asset } = selection.data;
  const redis = productionRedis(config.redisUrl);
  await redis.connect();
  const [video, delivery, connection] = await Promise.all([
    readReleasedVideo(redis, renderId, asset, process.env.WORKER_OUTPUT_ROOT ?? '/var/lib/faceless-studio/exports'),
    readDelivery(redis, renderId, asset),
    readYouTubeConnection(config)
  ]).finally(() => redis.quit().catch(() => undefined));
  if (!video) notFound();
  const href = outputDownloadUrl(video.filePath);
  const canSend = connection.status === 'saved' && (!delivery || delivery.state === 'retryable');
  const overdue = delivery?.state === 'sending' && Date.now() - Date.parse(delivery.updatedAt) > 12 * 60_000;
  const videoId = delivery?.videoId;
  return (
    <AppShell>
      <a href="/autopilot" className="tag w-fit">Back to Autopilot</a>
      <header>
        <h1 className="text-3xl font-semibold">Review private upload</h1>
        <p className="mt-2 text-sm text-ink-300">Your confirmation sends this specific export to YouTube with Private visibility.</p>
      </header>
      <section className="card space-y-3">
        <h2 className="text-xl font-semibold">{video.title}</h2>
        {href && <video className={'w-full rounded-lg bg-ink-950 ' + (asset === 'master' ? 'aspect-video max-w-lg' : 'aspect-[9/16] max-w-64')} aria-label="Review the exact export" src={href + '&preview=1'} controls playsInline preload="metadata" />}
        <details className="text-sm text-ink-300" open>
          <summary className="cursor-pointer">YouTube description and sources</summary>
          <p className="mt-2 whitespace-pre-wrap break-words">{video.description}</p>
        </details>
        {delivery && <div role="status" className="space-y-2 border-t border-ink-800 pt-3">
          <p>{overdue ? 'Upload confirmation is overdue. Check YouTube Studio.' : deliveryLabel[delivery.state]}</p>
          {delivery.detail && <p className="text-sm text-ink-300">{delivery.detail}</p>}
          {videoId && <a className="tag" href={'https://studio.youtube.com/video/' + encodeURIComponent(videoId) + '/edit'} target="_blank" rel="noreferrer">Open uploaded video in YouTube Studio</a>}
          {(!videoId && (delivery.state === 'needs_review' || overdue)) && <a className="tag" href="https://studio.youtube.com/" target="_blank" rel="noreferrer">Check YouTube Studio</a>}
          {(delivery.state === 'queued' || (delivery.state === 'sending' && !overdue)) && <a className="tag" href={'/autopilot/upload/' + renderId + '/' + asset}>Refresh status</a>}
        </div>}
      </section>
      {connection.status !== 'saved' && <p className="text-sm text-ink-300">Connect your channel from Autopilot to enable private uploads.</p>}
      {canSend && connection.status === 'saved' && (
        <form className="card grid max-w-xl gap-4" action="/api/autopilot/upload" method="post">
          <input type="hidden" name="renderId" value={renderId} />
          <input type="hidden" name="asset" value={asset} />
          <input type="hidden" name="channelId" value={connection.channelId} />
          <input type="hidden" name="approval" value={approvalFor(video, connection.channelId)} />
          <p className="text-sm">Destination {connection.name} · {connection.channelId}</p>
          <p className="text-xs text-ink-300">Autopilot's suggested audience is {video.audience.replace('_', ' ')}. Set the actual audience below.</p>
          <label className="grid gap-1 text-sm">Made for kids
            <select className="rounded-lg border border-ink-700 bg-ink-950 px-3 py-2" name="confirmedAudience" defaultValue="" required>
              <option value="" disabled>Select an audience</option>
              <option value="yes">Yes, made for kids</option>
              <option value="no">No, general audience</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">Realistic altered or synthetic content
            <select className="rounded-lg border border-ink-700 bg-ink-950 px-3 py-2" name="confirmedSyntheticMedia" defaultValue="" required>
              <option value="" disabled>Select a disclosure setting</option>
              <option value="yes">Yes, disclose realistic altered or synthetic content</option>
              <option value="no">No realistic altered or synthetic content</option>
            </select>
          </label>
          <button className="btn-primary w-fit" type="submit">{delivery?.state === 'retryable' ? 'Retry private upload' : 'Upload as private'}</button>
        </form>
      )}
    </AppShell>
  );
}
