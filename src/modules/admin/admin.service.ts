import type { Sql } from '../../db/client.js';
import { AppError } from '../../errors/app-error.js';
import type { AuthAdmin } from '../../lib/auth-admin.js';
import type { Logger } from '../../lib/logger.js';
import { adjustCredits, grantModules, lockStudent, returnReviewCredit, setSeat } from '../access/access.service.js';
import * as repo from './admin.repository.js';
import {
  inviteResponse,
  mentorResponse,
  mentorsResponse,
  overviewResponse,
  reviewResponse,
  reviewsResponse,
  studentResponse,
  studentsResponse,
  type CancelBody,
  type CreditBody,
  type EnrollmentBody,
  type InviteBody,
  type InviteResponse,
  type MentorPatchBody,
  type MentorResponse,
  type MentorsResponse,
  type OverviewResponse,
  type ReassignBody,
  type ReviewResponse,
  type ReviewsResponse,
  type StudentPatchBody,
  type StudentResponse,
  type StudentsResponse,
} from './admin.schemas.js';

/** The first escalation step: d4yfe src/data/portal.ts escalationRule[0] ("Mentor reminder" on day 5). */
export const ESCALATION_DAYS = 5;

/** A reassigned review gets the same time as a new one (D16). */
const REVIEW_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export type AdminService = ReturnType<typeof createAdminService>;

export function createAdminService(sql: Sql, auth: AuthAdmin, logger: Logger) {
  return {
    getOverview: () => getOverview(sql),
    getStudents: () => getStudents(sql),
    updateStudent: (adminId: string, id: string, body: StudentPatchBody) => updateStudent(sql, adminId, id, body),
    getMentors: () => getMentors(sql),
    updateMentor: (adminId: string, id: string, body: MentorPatchBody) => updateMentor(sql, adminId, id, body),
    invite: (adminId: string, body: InviteBody) => invite(sql, auth, logger, adminId, body),
    getReviews: () => getReviews(sql),
    reassign: (adminId: string, id: string, body: ReassignBody) => reassign(sql, adminId, id, body),
    cancel: (adminId: string, id: string, body: CancelBody) => cancel(sql, adminId, id, body),
    grantEnrollment: (adminId: string, body: EnrollmentBody) => grantEnrollment(sql, adminId, body),
    adjustCredits: (adminId: string, body: CreditBody) => changeCredits(sql, adminId, body),
  };
}

async function getOverview(sql: Sql): Promise<OverviewResponse> {
  const [cohorts, counts, open] = await Promise.all([repo.listCohorts(sql), repo.findCounts(sql), repo.listOpenReviews(sql)]);
  const now = new Date();
  return overviewResponse.parse({
    cohorts: cohorts.map((row) => ({
      id: row.id,
      name: row.name,
      capacity: row.capacity,
      seatsHeld: row.seats_held,
      startsOn: row.starts_on,
      endsOn: row.ends_on,
      isOpen: row.is_open,
    })),
    students: { total: counts.students, withSeat: counts.students_with_seat },
    mentors: { active: counts.mentors_active, onboarding: counts.mentors_onboarding, paused: counts.mentors_paused },
    reviews: {
      open: open.length,
      escalated: open.filter((row) => daysOpen(row.submitted_at, now) >= ESCALATION_DAYS).length,
      overdue: open.filter((row) => row.due_at < now).length,
      completedThisMonth: counts.completed_this_month,
    },
    pendingInvites: counts.pending_invites,
  });
}

// ---- students ----

async function getStudents(sql: Sql): Promise<StudentsResponse> {
  return studentsResponse.parse({ students: (await repo.listStudents(sql)).map(toStudent) });
}

async function getStudent(sql: Sql, id: string): Promise<StudentResponse> {
  const [row] = await repo.listStudents(sql, id);
  if (!row) throw AppError.notFound('Student not found');
  return studentResponse.parse(toStudent(row));
}

/** A new mentor applies to work they submit from now on; open reviews move only with reassign. */
async function updateStudent(sql: Sql, adminId: string, id: string, body: StudentPatchBody): Promise<StudentResponse> {
  const before = await getStudent(sql, id);
  if (body.primaryMentorId) await findMentor(sql, body.primaryMentorId);

  await sql.begin(async (tx) => {
    if (body.cohortId !== undefined) await setSeat(tx, id, body.cohortId, before.cohort?.id ?? null);
    if (body.primaryMentorId !== undefined) await repo.setPrimaryMentor(tx, id, body.primaryMentorId);
    await repo.audit(tx, adminId, 'student.update', `student:${id}`, {
      ...(body.cohortId !== undefined && { cohortId: body.cohortId, previousCohortId: before.cohort?.id ?? null }),
      ...(body.primaryMentorId !== undefined && {
        primaryMentorId: body.primaryMentorId,
        previousMentorId: before.mentor?.id ?? null,
      }),
    });
  });
  return getStudent(sql, id);
}

// ---- mentors ----

async function getMentors(sql: Sql): Promise<MentorsResponse> {
  const [mentors, invites] = await Promise.all([repo.listMentors(sql), repo.listPendingInvites(sql)]);
  return mentorsResponse.parse({ mentors: mentors.map(toMentor), pendingInvites: invites.map(toInvite) });
}

async function findMentor(sql: Sql, id: string): Promise<repo.MentorRow> {
  const [row] = await repo.listMentors(sql, id);
  if (!row) throw AppError.badRequest('That person isn’t a mentor');
  return row;
}

async function updateMentor(sql: Sql, adminId: string, id: string, body: MentorPatchBody): Promise<MentorResponse> {
  const [before] = await repo.listMentors(sql, id);
  if (!before) throw AppError.notFound('Mentor not found');

  const changes: repo.MentorChanges = {};
  if (body.title !== undefined) changes.title = body.title;
  if (body.status !== undefined) changes.status = body.status;
  if (body.schedulingUrl !== undefined) changes.scheduling_url = body.schedulingUrl;
  if (body.monthlyReviewLimit !== undefined) changes.monthly_review_limit = body.monthlyReviewLimit;
  if (body.monthlySessionLimit !== undefined) changes.monthly_session_limit = body.monthlySessionLimit;
  // A date already recorded stays as it was; false clears it.
  if (body.orientationDone !== undefined) {
    changes.orientation_done_at = body.orientationDone ? (before.orientation_done_at ?? new Date()) : null;
  }
  if (body.confidentialitySigned !== undefined) {
    changes.confidentiality_signed_at = body.confidentialitySigned ? (before.confidentiality_signed_at ?? new Date()) : null;
  }

  const status = changes.status ?? before.status;
  const oriented = changes.orientation_done_at !== undefined ? changes.orientation_done_at : before.orientation_done_at;
  const signed =
    changes.confidentiality_signed_at !== undefined ? changes.confidentiality_signed_at : before.confidentiality_signed_at;
  if (status === 'active' && (!oriented || !signed)) {
    throw AppError.badRequest('A mentor can be active only after orientation and the confidentiality agreement');
  }

  await sql.begin(async (tx) => {
    await repo.updateMentor(tx, id, changes);
    await repo.audit(tx, adminId, 'mentor.update', `mentor:${id}`, { ...body });
  });
  const [after] = await repo.listMentors(sql, id);
  return mentorResponse.parse(toMentor(after!));
}

/**
 * Writes the invite, then asks Supabase to email the link (D23). Refuses an address that already
 * has an account: if it isn't the invitee's, an admin deletes it in Supabase first (runbook §6).
 * An invitee whose link expired before they used it gets a new one.
 */
async function invite(
  sql: Sql,
  auth: AuthAdmin,
  logger: Logger,
  adminId: string,
  { email, role, fullName }: InviteBody,
): Promise<InviteResponse> {
  const account = await repo.findAccount(sql, email);
  const resend = account?.invited === true && !account.confirmed && account.role === role;
  if (account && !resend) throw accountExists();

  const saved = resend ? await repo.findInvite(sql, email) : await repo.saveInvite(sql, email, role, adminId);
  let result: 'sent' | 'exists';
  try {
    result = await auth.invite(email, fullName ?? null);
  } catch (err) {
    if (!resend) await repo.deletePendingInvite(sql, email);
    logger.error({ err }, 'invite failed');
    throw new AppError(502, 'invite_failed', 'The invite email couldn’t be sent. Try again in a moment.');
  }
  if (result === 'exists') {
    // Someone registered the address between our check and Supabase's.
    if (!resend) await repo.deletePendingInvite(sql, email);
    throw accountExists();
  }

  await repo.audit(sql, adminId, resend ? 'invite.resend' : 'invite.send', `invite:${email}`, { role });
  return inviteResponse.parse(toInvite(saved ?? { email, role, created_at: new Date() }));
}

const accountExists = () =>
  new AppError(
    409,
    'account_exists',
    'An account already exists for this email. If it isn’t theirs, delete it in Supabase (Authentication → Users) and invite again.',
  );

// ---- reviews ----

async function getReviews(sql: Sql): Promise<ReviewsResponse> {
  const now = new Date();
  return reviewsResponse.parse({ reviews: (await repo.listOpenReviews(sql)).map((row) => toReview(row, now)) });
}

async function findOpenReview(sql: Sql, id: string): Promise<repo.ReviewRow> {
  const [row] = await repo.listOpenReviews(sql, id);
  if (!row) throw reviewClosed();
  return row;
}

/** The old review stays as history; the new mentor starts with a blank review and a new due date (D16). */
async function reassign(sql: Sql, adminId: string, id: string, { mentorId }: ReassignBody): Promise<ReviewResponse> {
  const review = await findOpenReview(sql, id);
  if (review.mentor_id === mentorId) throw AppError.badRequest('This review is already with that mentor');
  const mentor = await findMentor(sql, mentorId);
  if (!mentor.can_take_work) throw AppError.badRequest('That mentor isn’t active, so they can’t take reviews');

  const newId = await sql.begin(async (tx) => {
    // Stops if the review closed meanwhile, so a submission never has two live reviews.
    if (!(await repo.closeReview(tx, id, 'reassigned'))) throw reviewClosed();
    const created = await repo.insertReview(tx, review.submission_id, mentorId, new Date(Date.now() + REVIEW_DAYS * DAY_MS));
    await repo.audit(tx, adminId, 'review.reassign', `review:${id}`, {
      fromMentorId: review.mentor_id,
      toMentorId: mentorId,
      newReviewId: created,
    });
    return created;
  });
  const [row] = await repo.listOpenReviews(sql, newId);
  return reviewResponse.parse(toReview(row!, new Date()));
}

/** The student gets the round back in the same transaction, so it's returned once at most (D16). */
async function cancel(sql: Sql, adminId: string, id: string, body: CancelBody): Promise<{ id: string; status: 'cancelled' }> {
  const review = await findOpenReview(sql, id);
  await sql.begin(async (tx) => {
    await lockStudent(tx, review.student_id);
    if (!(await repo.closeReview(tx, id, 'cancelled'))) throw reviewClosed();
    await returnReviewCredit(tx, review.student_id, id, adminId);
    await repo.audit(tx, adminId, 'review.cancel', `review:${id}`, { studentId: review.student_id, reason: body?.reason ?? null });
  });
  return { id, status: 'cancelled' };
}

const reviewClosed = () => new AppError(409, 'review_closed', 'This review is no longer open');

// ---- grants ----

/**
 * A manual or hardship grant (D3, D22). A student without a seat gets one in `cohortId`, under
 * the same lock and capacity check as checkout (D14).
 */
async function grantEnrollment(
  sql: Sql,
  adminId: string,
  { studentId, moduleSlugs, source, cohortId }: EnrollmentBody,
): Promise<StudentResponse> {
  const before = await getStudent(sql, studentId);
  const current = before.cohort?.id ?? null;
  if (current && cohortId && cohortId !== current) {
    throw new AppError(409, 'has_seat', 'This student has a seat in another cohort. Move them first.');
  }
  const seat = current ?? cohortId;
  if (!seat) throw AppError.badRequest('This student has no seat yet. Choose a cohort.');

  await sql.begin(async (tx) => {
    await setSeat(tx, studentId, seat, current);
    const granted = await grantModules(tx, studentId, moduleSlugs, source, adminId);
    await repo.audit(tx, adminId, 'enrollment.grant', `student:${studentId}`, {
      source,
      cohortId: seat,
      newSeat: !current,
      modules: granted,
    });
  });
  return getStudent(sql, studentId);
}

async function changeCredits(sql: Sql, adminId: string, { studentId, kind, delta, reason }: CreditBody): Promise<StudentResponse> {
  await getStudent(sql, studentId);
  await sql.begin(async (tx) => {
    await lockStudent(tx, studentId);
    const balance = await adjustCredits(tx, studentId, { kind, delta, reason }, adminId);
    await repo.audit(tx, adminId, 'credit.adjust', `student:${studentId}`, { kind, delta, reason, balance });
  });
  return getStudent(sql, studentId);
}

// ---- shapes ----

/** Whole days since `from`, as the frontend's reviewAge counts them. */
export function daysOpen(from: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));
}

function toStudent(row: repo.StudentRow): StudentResponse {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    track: row.track,
    cycle: row.cycle,
    cohort: row.cohort_id && row.cohort_name ? { id: row.cohort_id, name: row.cohort_name } : null,
    mentor: row.mentor_id ? { id: row.mentor_id, name: row.mentor_name } : null,
    modules: { enrolled: row.enrolled, completed: row.completed },
    credits: { review: row.review_credits, oneOnOne: row.one_on_one_credits },
    joinedAt: row.joined_at.toISOString(),
  };
}

function toMentor(row: repo.MentorRow): MentorResponse {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    title: row.title,
    status: row.status,
    orientationDoneAt: row.orientation_done_at?.toISOString() ?? null,
    confidentialitySignedAt: row.confidentiality_signed_at?.toISOString() ?? null,
    schedulingUrl: row.scheduling_url,
    students: row.students,
    openReviews: row.open_reviews,
    reviewsThisMonth: row.reviews_this_month,
    monthlyReviewLimit: row.monthly_review_limit,
    monthlySessionLimit: row.monthly_session_limit,
    hours: row.hours,
  };
}

function toInvite(row: repo.InviteRow): InviteResponse {
  return { email: row.email, role: row.role, invitedAt: row.created_at.toISOString() };
}

function toReview(row: repo.ReviewRow, now: Date): ReviewResponse {
  return {
    id: row.id,
    student: { id: row.student_id, name: row.student_name },
    mentor: { id: row.mentor_id, name: row.mentor_name },
    title: row.title,
    moduleSlug: row.module_slug,
    status: row.status,
    submittedAt: row.submitted_at.toISOString(),
    assignedAt: row.assigned_at.toISOString(),
    dueAt: row.due_at.toISOString(),
    daysOpen: daysOpen(row.submitted_at, now),
  };
}
