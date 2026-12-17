import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { approvalFor, readReleasedVideo, submitPrivateUpload } from '@/autonomy/private-delivery';
import { productionRedis } from '@/autonomy/production-state';
import { privateUploadApproval, uploadReviewPath, type PrivateUploadJob } from '@/lib/autopilot-upload-input';
import { config } from '@/lib/config';
import { readYouTubeConnection } from '@/lib/youtube-connection';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (request.headers.get('origin') !== new URL(config.appUrl).origin) {
    return NextResponse.json({ error: 'invalid_origin' }, { status: 403 });
  }
  const form = await request.formData().catch(() => null);
  const input = privateUploadApproval.safeParse(form && Object.fromEntries(form));
  if (!input.success) {
    return NextResponse.json({ error: 'review_required', detail: 'Choose an audience and a disclosure setting on the review page.' }, { status: 400 });
  }
  if (!config.redisUrl) return NextResponse.json({ error: 'queue_disabled' }, { status: 503 });
  const { renderId, asset, channelId, approval, confirmedAudience, confirmedSyntheticMedia } = input.data;
  const connection = await readYouTubeConnection(config);
  if (connection.status !== 'saved' || connection.channelId !== channelId) {
    return NextResponse.json({ error: 'channel_changed', detail: 'Reconnect YouTube and review the upload again.' }, { status: 409 });
  }

  const redis = productionRedis(config.redisUrl);
  try {
    await redis.connect();
    const video = await readReleasedVideo(redis, renderId, asset, process.env.WORKER_OUTPUT_ROOT ?? '/var/lib/faceless-studio/exports');
    if (!video || approvalFor(video, channelId) !== approval) {
      return NextResponse.json({ error: 'release_changed', detail: 'Review the current release before uploading.' }, { status: 409 });
    }
    const job: PrivateUploadJob = {
      id: randomUUID(), renderId, asset, channelId, approval,
      kind: 'autopilot-private-upload', enqueuedAt: new Date().toISOString(),
      madeForKids: confirmedAudience === 'yes', containsSyntheticMedia: confirmedSyntheticMedia === 'yes'
    };
    await submitPrivateUpload(redis, job);
    return NextResponse.redirect(new URL(uploadReviewPath(renderId, asset), config.appUrl), 303);
  } catch {
    return NextResponse.json({ error: 'queue_unavailable', detail: 'Open the upload review to check the result.' }, { status: 503 });
  } finally {
    if (redis.isOpen) await redis.quit().catch(() => undefined);
  }
}
