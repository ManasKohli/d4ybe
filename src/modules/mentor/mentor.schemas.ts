import { z } from 'zod';

/** Rubric criteria are scored 1 to 4 (d4yfe src/data/portal.ts rubricScale). */
const scores = z.record(z.string(), z.number().int().min(1).max(4));
const strengths = z.string().trim().max(5000);
const priority = z.string().trim().max(500);
const priorities = z.array(priority.min(1)).max(3);
const followUp = z.string().trim().max(2000);
/** The `path` from feedback-upload-url, once the file is uploaded. Leave it out to keep the saved file; null removes it. */
const feedbackFilePath = z.string().max(1024).nullable().optional();

export const idParams = z.object({ id: z.guid() });

export type IdParams = z.infer<typeof idParams>;

export const answerParams = z.object({ id: z.guid(), answerId: z.guid() });

export type AnswerParams = z.infer<typeof answerParams>;

/** PUT /mentor/reviews/:id: replaces the whole draft, so anything left out is cleared (except the file). */
export const draftBody = z.strictObject({
  scores: scores.default({}),
  strengths: strengths.default(''),
  // The form has three boxes; a draft may leave some empty.
  priorities: z
    .array(priority)
    .max(3)
    .transform((list) => list.filter(Boolean))
    .default([]),
  followUp: followUp.default(''),
  feedbackFilePath,
});

export type DraftBody = z.infer<typeof draftBody>;

/** POST /mentor/reviews/:id/complete: the whole review, with every criterion scored. */
export const completeBody = z.strictObject({
  scores,
  strengths: strengths.min(1),
  priorities: priorities.min(1),
  followUp: followUp.min(1),
  feedbackFilePath,
});

export type CompleteBody = z.infer<typeof completeBody>;

const queueItem = z.object({
  id: z.guid(),
  student: z.string().nullable(),
  track: z.enum(['Canada', 'US']).nullable(),
  title: z.string(),
  moduleSlug: z.string(),
  submittedAt: z.iso.datetime(),
  dueAt: z.iso.datetime(),
  status: z.enum(['new', 'due-soon', 'overdue', 'in-review', 'completed']),
});

/** GET /mentor/reviews: open reviews, the one due first at the top. */
export const reviewsResponse = z.object({ reviews: z.array(queueItem) });

export type ReviewsResponse = z.infer<typeof reviewsResponse>;

/** GET /mentor/dashboard */
export const dashboardResponse = reviewsResponse.extend({
  thisMonth: z.object({ reviews: z.number().int(), reviewLimit: z.number().int(), hours: z.number() }),
});

export type DashboardResponse = z.infer<typeof dashboardResponse>;

/** GET /mentor/reviews/:id */
export const reviewResponse = queueItem.extend({
  note: z.string().nullable(),
  answers: z.array(
    z.object({
      id: z.guid(),
      kind: z.enum(['file', 'video_link', 'text']),
      label: z.string(),
      /** Open it with GET /mentor/reviews/:id/answers/:answerId/file. */
      fileName: z.string().nullable(),
      videoUrl: z.string().nullable(),
      body: z.string().nullable(),
    }),
  ),
  /** What to score, in order. */
  criteria: z.array(z.string()),
  scores: z.record(z.string(), z.number()),
  strengths: z.string().nullable(),
  priorities: z.array(z.string()),
  followUp: z.string().nullable(),
  feedbackFileName: z.string().nullable(),
});

export type ReviewResponse = z.infer<typeof reviewResponse>;

/** POST /mentor/hours: time spent outside reviews, such as a session (D2). */
export const hoursBody = z.strictObject({
  date: z.iso.date().refine((date) => date >= '2020-01-01', 'Check the year'),
  activity: z.string().trim().min(1).max(200),
  hours: z.number().min(0.25).max(24).multipleOf(0.25),
});

export type HoursBody = z.infer<typeof hoursBody>;

/** GET /mentor/hours, newest first. */
export const hoursResponse = z.object({
  entries: z.array(
    z.object({
      id: z.guid(),
      date: z.iso.date(),
      activity: z.string(),
      student: z.string().nullable(),
      hours: z.number(),
      source: z.enum(['review', 'manual']),
    }),
  ),
});

export type HoursResponse = z.infer<typeof hoursResponse>;
