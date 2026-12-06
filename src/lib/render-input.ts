import { z } from 'zod';

export const renderJobInput = z.object({
  userId: z.string().regex(/^[A-Za-z0-9_-]{8,120}$/),
  projectId: z.string().regex(/^[A-Za-z0-9_-]{8,120}$/),
  title: z.string().trim().min(2).max(160),
  script: z.string().trim().min(8).max(5000).optional(),
  durationMinutes: z.number().min(1).max(60).default(8),
  shortsCount: z.number().int().min(0).max(10).default(1),
  shortDurationSeconds: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]).optional(),
  storyboardScenes: z.number().int().min(1).max(40).default(8),
  style: z.enum(['cinematic', 'cinematic-clean', 'punchy', 'documentary']).default('cinematic-clean')
});
