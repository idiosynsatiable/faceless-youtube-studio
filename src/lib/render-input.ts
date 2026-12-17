import { z } from 'zod';

export const AUTONOMOUS_WORKSPACE_ID = 'autonomous-studio';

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

// Producer-only fields are stripped by the public render route above.
export const autonomousRenderPlan = z.object({
  voice: z.enum(['offline', 'openai']),
  thumbnailText: z.string().min(2).max(34),
  scenes: z.array(z.object({
    heading: z.string().min(2).max(64),
    narration: z.string().min(20).max(950),
    motion: z.enum(['push-in', 'pull-back', 'still'])
  })).min(3).max(10),
  shorts: z.array(z.number().int().min(1).max(10)).max(4),
  notes: z.string().min(1).max(14000)
});
export type AutonomousRenderPlan = z.infer<typeof autonomousRenderPlan>;

export const renderQueueInput = renderJobInput.required()
  .partial({ script: true, shortDurationSeconds: true })
  .extend({ autonomousPlan: autonomousRenderPlan.optional() })
  .refine((job) => !job.autonomousPlan || (
    job.userId === AUTONOMOUS_WORKSPACE_ID && job.script !== undefined &&
    job.autonomousPlan.scenes.length === job.storyboardScenes &&
    job.autonomousPlan.scenes.map((scene) => scene.narration).join('\n\n') === job.script &&
    job.autonomousPlan.shorts.every((index) => index <= job.storyboardScenes)
  ));
