import type { PrivateUploadJob } from '@/lib/autopilot-upload-input';
import { config as settings } from '@/lib/config';
import { youtubeClient } from '@/lib/youtube-client-store';
import { decryptSecret } from '@/lib/crypto-vault';
import { getPrisma } from '@/lib/db';
import { verifyTargetChannel, type FetchLike } from '@/lib/youtube-client';
import { YOUTUBE_OPERATOR_EMAIL, youtubeConnectionSetup } from '@/lib/youtube-connection';
import { approvalFor, changeDelivery, readReleasedVideo } from '@/autonomy/private-delivery';
import { productionRedis } from '@/autonomy/production-state';
import { uploadVideoToYouTube, type YouTubeUploadFailure } from './youtube-uploader';
import type { JobOutcome, WorkerConfig } from './types';

const guidance: Record<YouTubeUploadFailure['reason'], string> = {
  refresh_failed: 'Reconnect your YouTube channel, then retry.',
  target_channel_unverified: 'Google could not verify the approved channel. Reconnect it, then retry.',
  init_failed: 'YouTube could not open an upload session. Retry when the service is available.',
  init_no_location: 'YouTube did not return a usable upload session. You can retry.',
  file_unreadable: 'The export is unavailable. Restore it before retrying.',
  file_changed: 'The export changed. Render and review a new export.',
  file_too_large: 'This export exceeds the 200 MB transfer limit. Download it and upload it in YouTube Studio.',
  put_failed: 'The upload result could not be confirmed. Check YouTube Studio before uploading another copy.'
};

async function getRefreshToken(channelId: string): Promise<string | null> {
  if (youtubeConnectionSetup({ ...settings, youtube: await youtubeClient(settings) }).length ||
      (settings.autonomy.targetChannelId && settings.autonomy.targetChannelId !== channelId)) return null;
  const channel = await getPrisma()?.channel.findFirst({
    where: { user: { email: YOUTUBE_OPERATOR_EMAIL }, oauthConnected: true, youtubeChannelId: channelId },
    select: { oauthRefreshTokenCipher: true, oauthRefreshTokenIv: true, oauthRefreshTokenAuthTag: true },
    orderBy: { oauthTokenUpdatedAt: 'desc' }
  });
  if (!channel?.oauthRefreshTokenCipher || !channel.oauthRefreshTokenIv || !channel.oauthRefreshTokenAuthTag) return null;
  return decryptSecret({
    cipher: channel.oauthRefreshTokenCipher, iv: channel.oauthRefreshTokenIv, authTag: channel.oauthRefreshTokenAuthTag
  });
}

export async function deliverPrivateVideo(
  job: PrivateUploadJob,
  config: WorkerConfig,
  deps: { redisUrl?: string; refreshToken?: typeof getRefreshToken; fetch?: FetchLike } = {}
): Promise<JobOutcome> {
  const redis = productionRedis(deps.redisUrl ?? settings.redisUrl);
  const outcome: JobOutcome = { jobId: job.id, status: 'rejected', outputs: [], log: [] };
  await redis.connect();
  try {
    const started = await changeDelivery(redis, job, 'queued', 'sending');
    if (!started) {
      await changeDelivery(redis, job, 'sending', 'needs_review', { detail: guidance.put_failed });
      return outcome;
    }

    const finish = async (state: 'retryable' | 'needs_review', detail: string) => {
      await changeDelivery(redis, job, 'sending', state, { detail });
      return { ...outcome, errorMessage: detail };
    };
    let result: Awaited<ReturnType<typeof uploadVideoToYouTube>>;
    try {
      const video = await readReleasedVideo(redis, job.renderId, job.asset, config.outputsRoot);
      if (!video || approvalFor(video, job.channelId) !== job.approval) {
        return await finish('retryable', 'The reviewed export is unavailable or changed. Open Autopilot to review it again.');
      }
      const token = await (deps.refreshToken ?? getRefreshToken)(job.channelId).catch(() => null);
      if (!token) return await finish('retryable', 'Reconnect the approved YouTube channel, then retry.');
      const fetcher = deps.fetch ?? fetch;
      result = await uploadVideoToYouTube({
        filePath: video.filePath,
        expectedSha256: video.sha256,
        refreshToken: token,
        verifyChannel: async (accessToken) => (await verifyTargetChannel(
          accessToken, settings.autonomy.targetHandle, job.channelId, (url, init) =>
            fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) })
        )).ok,
        title: video.title,
        description: video.description,
        categoryId: '27',
        tags: [],
        privacyStatus: 'private',
        madeForKids: job.madeForKids,
        containsSyntheticMedia: job.containsSyntheticMedia
      }, fetcher);
    } catch {
      return await finish('needs_review', guidance.put_failed);
    }
    if (!result.ok) {
      const state = result.reason === 'put_failed' ? 'needs_review' : 'retryable';
      return await finish(state, guidance[result.reason]);
    }
    await changeDelivery(redis, job, 'sending', 'uploaded', { videoId: result.videoId });
    return { ...outcome, status: 'completed', log: ['YouTube accepted the private upload.'] };
  } finally {
    if (redis.isOpen) await redis.quit().catch(() => undefined);
  }
}
