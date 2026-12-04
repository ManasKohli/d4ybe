import { z } from 'zod';

const slug = z
  .string()
  .max(100)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Not a valid slug');

/** POST /student/progress: mark one chapter complete (D19). */
export const progressBody = z.strictObject({ moduleSlug: slug, chapterSlug: slug });

export type ProgressBody = z.infer<typeof progressBody>;

export const progressResponse = z.object({
  moduleSlug: z.string(),
  chapterSlug: z.string(),
  completedAt: z.iso.datetime(),
});

export type ProgressResponse = z.infer<typeof progressResponse>;
