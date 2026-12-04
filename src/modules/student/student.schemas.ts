import { z } from 'zod';

const track = z.enum(['Canada', 'US']);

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

const assignment = z.object({
  id: z.guid(),
  title: z.string(),
  moduleSlug: z.string(),
  instructions: z.string().nullable(),
  /** The answers it expects, in order (D36). */
  answerSpec: z.array(z.enum(['file', 'video_link', 'text'])),
  /** FE status labels, worked out on read and never stored (section 4). */
  status: z.enum(['not-started', 'due-soon', 'overdue', 'submitted', 'in-review', 'feedback-ready', 'revise', 'completed']),
  /** Whether a new version may be sent. Review rounds left are in GET /me. */
  canSubmit: z.boolean(),
  dueAt: z.iso.datetime().nullable(),
  /** The latest version. */
  submittedAt: z.iso.datetime().nullable(),
  reviewedAt: z.iso.datetime().nullable(),
  /** For GET /student/feedback/:id; set once the latest version's review is complete. */
  feedbackId: z.guid().nullable(),
});

/** GET /student/assignments */
export const assignmentsResponse = z.object({ assignments: z.array(assignment) });

export type AssignmentsResponse = z.infer<typeof assignmentsResponse>;

const event = z.object({
  id: z.guid(),
  title: z.string(),
  kind: z.enum(['live', 'group', 'drop-in']),
  moduleSlug: z.string().nullable(),
  track: track.nullable(),
  startsAt: z.iso.datetime(),
  durationMin: z.number().int(),
  joinUrl: z.string().nullable(),
});

/** GET /student/sessions: upcoming events, and the student's mentor with their booking link (D2). */
export const sessionsResponse = z.object({
  events: z.array(event),
  mentor: z
    .object({ name: z.string().nullable(), title: z.string().nullable(), schedulingUrl: z.string().nullable() })
    .nullable(),
});

export type SessionsResponse = z.infer<typeof sessionsResponse>;

/** GET /student/home: everything on the page except the profile and credits, which GET /me returns. */
export const homeResponse = z.object({
  modules: z.array(
    z.object({
      slug: z.string(),
      status: z.enum(['available', 'enrolled', 'in-progress', 'complete']),
      done: z.number().int(),
      total: z.number().int(),
      /** Where to resume; null when the module is complete or not open to the student. */
      nextChapter: z.string().nullable(),
    }),
  ),
  assignments: z.array(assignment),
  events: z.array(event),
});

export type HomeResponse = z.infer<typeof homeResponse>;

const feedbackSummary = z.object({
  id: z.guid(),
  assignmentId: z.guid(),
  assignmentTitle: z.string(),
  moduleSlug: z.string(),
  reviewer: z.string().nullable(),
  reviewerTitle: z.string().nullable(),
  completedAt: z.iso.datetime(),
});

/** GET /student/feedback */
export const feedbackListResponse = z.object({ feedback: z.array(feedbackSummary) });

export type FeedbackListResponse = z.infer<typeof feedbackListResponse>;

export const feedbackParams = z.object({ id: z.guid() });

export type FeedbackParams = z.infer<typeof feedbackParams>;

/** GET /student/feedback/:id */
export const feedbackResponse = feedbackSummary.extend({
  scores: z.record(z.string(), z.number()),
  strengths: z.string().nullable(),
  priorities: z.array(z.string()),
  followUp: z.string().nullable(),
  /** The mentor's commented document (D28). The storage path stays on the server. */
  feedbackFileName: z.string().nullable(),
});

export type FeedbackResponse = z.infer<typeof feedbackResponse>;

/** Text, or a number typed without quotes. */
const fact = z.union([z.string(), z.number()]).pipe(z.coerce.string());

/** GET /student/schools */
export const schoolsResponse = z.object({
  schools: z.array(
    z.object({
      id: z.guid(),
      name: z.string(),
      place: z.string(),
      degree: z.string(),
      country: track,
      casper: z.boolean(),
      interview: z.string().nullable(),
      url: z.string().nullable(),
      coordinates: z.object({ lat: z.number(), lon: z.number() }).nullable(),
      // Typed by hand in Studio: one malformed school must not take the page down for everyone.
      facts: z.array(z.tuple([fact, fact])).catch([]),
      verifiedAt: z.string().nullable(),
    }),
  ),
});

export type SchoolsResponse = z.infer<typeof schoolsResponse>;
