import { z } from 'zod';

const person = z.object({ id: z.guid(), name: z.string().nullable() });
const moduleSlug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(100);
const mentorStatus = z.enum(['onboarding', 'active', 'paused']);

export const idParams = z.object({ id: z.guid() });

export type IdParams = z.infer<typeof idParams>;

// ---- overview ----

/** GET /admin/overview: one request for the whole page. Hardship applications stay off-platform (D3). */
export const overviewResponse = z.object({
  cohorts: z.array(
    z.object({
      id: z.guid(),
      name: z.string(),
      capacity: z.number().int(),
      /** Members plus open checkouts (D14). */
      seatsHeld: z.number().int(),
      startsOn: z.iso.date().nullable(),
      endsOn: z.iso.date().nullable(),
      isOpen: z.boolean(),
    }),
  ),
  students: z.object({ total: z.number().int(), withSeat: z.number().int() }),
  mentors: z.object({ active: z.number().int(), onboarding: z.number().int(), paused: z.number().int() }),
  reviews: z.object({
    open: z.number().int(),
    /** Open for ESCALATION_DAYS or more since the student submitted (D4). */
    escalated: z.number().int(),
    /** Past the mentor's due date. */
    overdue: z.number().int(),
    completedThisMonth: z.number().int(),
  }),
  pendingInvites: z.number().int(),
});

export type OverviewResponse = z.infer<typeof overviewResponse>;

// ---- students ----

const studentRow = z.object({
  id: z.guid(),
  name: z.string().nullable(),
  email: z.string(),
  track: z.enum(['Canada', 'US']).nullable(),
  cycle: z.string().nullable(),
  /** Null until they hold a seat. */
  cohort: z.object({ id: z.guid(), name: z.string() }).nullable(),
  mentor: person.nullable(),
  /** Enrolled modules, and how many of them have every chapter done. */
  modules: z.object({ enrolled: z.array(z.string()), completed: z.number().int() }),
  credits: z.object({ review: z.number().int(), oneOnOne: z.number().int() }),
  joinedAt: z.iso.datetime(),
});

export const studentResponse = studentRow;

export type StudentResponse = z.infer<typeof studentResponse>;

/** GET /admin/students: everyone with a student account, seat or not, by name. */
export const studentsResponse = z.object({ students: z.array(studentRow) });

export type StudentsResponse = z.infer<typeof studentsResponse>;

/** PATCH /admin/students/:id. Null takes the mentor or the seat away. */
export const studentPatchBody = z
  .strictObject({
    primaryMentorId: z.guid().nullable().optional(),
    cohortId: z.guid().nullable().optional(),
  })
  .refine((body) => body.primaryMentorId !== undefined || body.cohortId !== undefined, 'Nothing to change');

export type StudentPatchBody = z.infer<typeof studentPatchBody>;

// ---- mentors ----

const mentorRow = z.object({
  id: z.guid(),
  name: z.string().nullable(),
  email: z.string(),
  title: z.string().nullable(),
  status: mentorStatus,
  orientationDoneAt: z.iso.datetime().nullable(),
  confidentialitySignedAt: z.iso.datetime().nullable(),
  schedulingUrl: z.string().nullable(),
  /** Students with this mentor as their primary mentor. */
  students: z.number().int(),
  openReviews: z.number().int(),
  reviewsThisMonth: z.number().int(),
  monthlyReviewLimit: z.number().int(),
  monthlySessionLimit: z.number().int(),
  /** Every volunteer hour logged, reviews included. */
  hours: z.number(),
});

export const mentorResponse = mentorRow;

export type MentorResponse = z.infer<typeof mentorResponse>;

const invite = z.object({ email: z.string(), role: z.enum(['mentor', 'admin']), invitedAt: z.iso.datetime() });

/** GET /admin/mentors, with the invites nobody has accepted yet (runbook section 6). */
export const mentorsResponse = z.object({ mentors: z.array(mentorRow), pendingInvites: z.array(invite) });

export type MentorsResponse = z.infer<typeof mentorsResponse>;

/** PATCH /admin/mentors/:id. `active` needs orientation and the confidentiality agreement. */
export const mentorPatchBody = z
  .strictObject({
    title: z.string().trim().min(1).max(200).nullable().optional(),
    status: mentorStatus.optional(),
    orientationDone: z.boolean().optional(),
    confidentialitySigned: z.boolean().optional(),
    schedulingUrl: z
      .url({ protocol: /^https$/ })
      .max(2048)
      .nullable()
      .optional(),
    monthlyReviewLimit: z.number().int().min(0).max(100).optional(),
    monthlySessionLimit: z.number().int().min(0).max(100).optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'Nothing to change');

export type MentorPatchBody = z.infer<typeof mentorPatchBody>;

/** POST /admin/mentors/invite (D23). */
export const inviteBody = z.strictObject({
  email: z.email().max(320).transform((email) => email.toLowerCase()),
  role: z.enum(['mentor', 'admin']).default('mentor'),
  fullName: z.string().trim().min(1).max(200).optional(),
});

export type InviteBody = z.infer<typeof inviteBody>;

export const inviteResponse = invite;

export type InviteResponse = z.infer<typeof inviteResponse>;

// ---- reviews ----

const reviewRow = z.object({
  id: z.guid(),
  student: person,
  mentor: person,
  title: z.string(),
  moduleSlug: z.string(),
  status: z.enum(['assigned', 'in_progress']),
  submittedAt: z.iso.datetime(),
  assignedAt: z.iso.datetime(),
  dueAt: z.iso.datetime(),
  /** Whole days since the student submitted; the escalation step is worked out from it (D4). */
  daysOpen: z.number().int(),
});

/** GET /admin/reviews: open reviews, oldest first. */
export const reviewsResponse = z.object({ reviews: z.array(reviewRow) });

export type ReviewsResponse = z.infer<typeof reviewsResponse>;

export const reviewResponse = reviewRow;

export type ReviewResponse = z.infer<typeof reviewResponse>;

/** POST /admin/reviews/:id/reassign: the new mentor starts fresh, with a new due date. */
export const reassignBody = z.strictObject({ mentorId: z.guid() });

export type ReassignBody = z.infer<typeof reassignBody>;

/** POST /admin/reviews/:id/cancel: the student gets the round back. */
export const cancelBody = z.strictObject({ reason: z.string().trim().min(1).max(300).optional() }).optional();

export type CancelBody = z.infer<typeof cancelBody>;

// ---- grants ----

/** POST /admin/enrollments: a manual or hardship seat (D3, D22). Gives a seat in `cohortId` if they have none. */
export const enrollmentBody = z.strictObject({
  studentId: z.guid(),
  moduleSlugs: z
    .array(moduleSlug)
    .min(1)
    .max(20)
    .transform((slugs) => [...new Set(slugs)]),
  source: z.enum(['hardship', 'admin']),
  cohortId: z.guid().optional(),
});

export type EnrollmentBody = z.infer<typeof enrollmentBody>;

/** POST /admin/credits: a negative delta records a one-on-one that happened (D2). */
export const creditBody = z.strictObject({
  studentId: z.guid(),
  kind: z.enum(['review', 'one_on_one']),
  delta: z
    .number()
    .int()
    .min(-100)
    .max(100)
    .refine((delta) => delta !== 0, 'Use a number other than 0'),
  reason: z.string().trim().min(1).max(500),
});

export type CreditBody = z.infer<typeof creditBody>;
