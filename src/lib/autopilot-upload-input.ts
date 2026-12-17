import { z } from 'zod';

export const uploadAsset = z.enum(['master', 'short-1', 'short-2', 'short-3', 'short-4']);
export type UploadAsset = z.infer<typeof uploadAsset>;

const id = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const uploadSelection = z.object({ renderId: id, asset: uploadAsset });
export const privateUploadJob = uploadSelection.extend({
  kind: z.literal('autopilot-private-upload'),
  id,
  enqueuedAt: z.string(),
  channelId: z.string().regex(/^UC[A-Za-z0-9_-]{22}$/),
  approval: digest,
  madeForKids: z.boolean(),
  containsSyntheticMedia: z.boolean()
});
export type PrivateUploadJob = z.infer<typeof privateUploadJob>;

export const privateUploadApproval = privateUploadJob.pick({ channelId: true, approval: true }).extend({
  renderId: id,
  asset: uploadAsset,
  confirmedAudience: z.enum(['yes', 'no']),
  confirmedSyntheticMedia: z.enum(['yes', 'no'])
});

export const MASTER_UPLOAD_PROFILE = 'YouTube long-form 16:9';
export function profileForUpload(asset: UploadAsset): string {
  return asset === 'master' ? MASTER_UPLOAD_PROFILE : 'YouTube Short ' + asset.slice(-1) + ' 9:16';
}

export function uploadReviewPath(renderId: string, asset: UploadAsset): string {
  return '/autopilot/upload/' + renderId + '/' + asset;
}
