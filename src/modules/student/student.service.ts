import type { Db, Sql } from '../../db/client.js';
import { AppError } from '../../errors/app-error.js';
import { uploadedFileName, type FileLink, type Storage, type UploadTarget } from '../../lib/storage.js';
import { lockStudent, useReviewCredit } from '../access/access.service.js';
import * as repo from './student.repository.js';
import {
  assignmentsResponse,
  feedbackListResponse,
  feedbackResponse,
  homeResponse,
  progressResponse,
  schoolsResponse,
  sessionsResponse,
  submissionResponse,
  type AssignmentsResponse,
  type FeedbackListResponse,
  type FeedbackResponse,
  type HomeResponse,
  type ProgressBody,
  type ProgressResponse,
  type SchoolsResponse,
  type SessionsResponse,
  type SubmissionBody,
  type SubmissionResponse,
} from './student.schemas.js';

/** Comes with a seat rather than an enrollment (docs/architecture.md section 8, D39). */
const SEAT_MODULE = 'start-here';

const DUE_SOON_MS = 3 * 24 * 60 * 60 * 1000;

type AssignmentStatus = AssignmentsResponse['assignments'][number]['status'];

/** Nothing new to send: a version is with the mentor, or no review is coming. */
const WAITING_OR_DONE: AssignmentStatus[] = ['submitted', 'in-review', 'completed'];

export type StudentService = ReturnType<typeof createStudentService>;

export function createStudentService(sql: Sql, storage: Storage) {
  return {
    completeChapter: (studentId: string, body: ProgressBody) => completeChapter(sql, studentId, body),
    getHome: (studentId: string) => getHome(sql, studentId),
    getAssignments: (studentId: string) => getAssignments(sql, studentId),
    createUpload: (studentId: string, assignmentId: string, fileName: string) =>
      createUpload(sql, storage, studentId, assignmentId, fileName),
    submit: (studentId: string, assignmentId: string, body: SubmissionBody) =>
      submit(sql, storage, studentId, assignmentId, body),
    getSessions: (studentId: string) => getSessions(sql, studentId),
    getFeedbackList: (studentId: string) => getFeedbackList(sql, studentId),
    getFeedback: (studentId: string, id: string) => getFeedback(sql, studentId, id),
    getFeedbackFile: (studentId: string, id: string) => getFeedbackFile(sql, storage, studentId, id),
    getSchools: () => getSchools(sql),
  };
}

/** The one rule for which modules a student can open. */
function openModules({ cohort_id, enrolled }: repo.AccessRow): string[] {
  return cohort_id ? [SEAT_MODULE, ...enrolled] : enrolled;
}

async function completeChapter(
  sql: Sql,
  studentId: string,
  { moduleSlug, chapterSlug }: ProgressBody,
): Promise<ProgressResponse> {
  if (!(await repo.chapterExists(sql, moduleSlug, chapterSlug))) {
    throw AppError.badRequest('Unknown module or chapter');
  }
  const access = await repo.findAccess(sql, studentId);
  if (!openModules(access).includes(moduleSlug)) throw AppError.forbidden('You do not have access to this module');

  const completedAt = await repo.saveProgress(sql, studentId, moduleSlug, chapterSlug);
  return progressResponse.parse({ moduleSlug, chapterSlug, completedAt: completedAt.toISOString() });
}

async function getHome(sql: Sql, studentId: string): Promise<HomeResponse> {
  const access = await repo.findAccess(sql, studentId);
  const [modules, assignments, events] = await Promise.all([
    repo.listModuleProgress(sql, studentId),
    loadAssignments(sql, studentId, access),
    loadEvents(sql, access),
  ]);
  const open = openModules(access);
  return homeResponse.parse({
    modules: modules.map((row) => moduleProgress(row, open.includes(row.slug))),
    assignments,
    events,
  });
}

async function getAssignments(sql: Sql, studentId: string): Promise<AssignmentsResponse> {
  const access = await repo.findAccess(sql, studentId);
  return assignmentsResponse.parse({ assignments: await loadAssignments(sql, studentId, access) });
}

async function createUpload(
  sql: Sql,
  storage: Storage,
  studentId: string,
  assignmentId: string,
  fileName: string,
): Promise<UploadTarget> {
  const { assignment } = await findSubmittable(sql, studentId, assignmentId);
  if (!assignment.answer_spec.includes('file')) throw AppError.badRequest('This assignment doesn’t take files');
  return storage.createUpload('submissions', studentId, fileName);
}

/**
 * Saves a new version. If the assignment is reviewed, the same transaction spends a review round and
 * gives the work to the student's mentor (D16), so none of it happens without the rest.
 */
async function submit(
  sql: Sql,
  storage: Storage,
  studentId: string,
  assignmentId: string,
  { items, note }: SubmissionBody,
): Promise<SubmissionResponse> {
  // Checked again under the lock. Storage is asked in between, so a slow answer never holds the lock.
  await findSubmittable(sql, studentId, assignmentId, items);
  const answers = await Promise.all(items.map((item) => toAnswer(storage, studentId, item)));

  return sql.begin(async (tx) => {
    // One submission at a time per student: a double-click can't send, or spend, twice.
    await lockStudent(tx, studentId);
    const { assignment, mentorId } = await findSubmittable(tx, studentId, assignmentId, items);

    const version = (assignment.version ?? 0) + 1;
    const saved = await repo.saveSubmission(tx, { assignmentId, studentId, version, note: note || null, items: answers });
    if (assignment.needs_review) {
      if (!mentorId) throw new AppError(409, 'no_mentor', 'You don’t have a mentor who can review this yet');
      await useReviewCredit(tx, studentId, await repo.createReview(tx, saved.id, mentorId));
    }
    return submissionResponse.parse({ id: saved.id, version, submittedAt: saved.submitted_at.toISOString() });
  });
}

async function toAnswer(
  storage: Storage,
  studentId: string,
  item: SubmissionBody['items'][number],
): Promise<repo.NewSubmission['items'][number]> {
  const answer = { kind: item.kind, label: item.label, storage_path: null, file_name: null, video_url: null, body: null };
  if (item.kind === 'text') return { ...answer, body: item.body };
  if (item.kind === 'video_link') return { ...answer, video_url: item.videoUrl };
  const fileName = uploadedFileName(studentId, item.path);
  if (!fileName || !(await storage.exists('submissions', item.path))) {
    throw AppError.badRequest('That upload didn’t finish. Choose the file again.');
  }
  return { ...answer, storage_path: item.path, file_name: fileName };
}

/** The assignment, if this student can see it, may send a version now, and the answers fit it. */
async function findSubmittable(sql: Db, studentId: string, assignmentId: string, items?: SubmissionBody['items']) {
  const access = await repo.findAccess(sql, studentId);
  const rows = access.cohort_id ? await repo.listAssignments(sql, studentId, access.cohort_id, openModules(access)) : [];
  const assignment = rows.find((row) => row.id === assignmentId.toLowerCase());
  if (!assignment) throw AppError.notFound('Assignment not found');
  if (WAITING_OR_DONE.includes(assignmentStatus(assignment, new Date()))) {
    throw new AppError(409, 'already_submitted', 'This assignment is already submitted');
  }
  if (items && items.map((item) => item.kind).join() !== assignment.answer_spec.join()) {
    throw AppError.badRequest('The answers don’t match this assignment');
  }
  return { assignment, mentorId: access.mentor_id };
}

async function getSessions(sql: Sql, studentId: string): Promise<SessionsResponse> {
  const access = await repo.findAccess(sql, studentId);
  const [events, mentor] = await Promise.all([loadEvents(sql, access), repo.findMentor(sql, studentId)]);
  return sessionsResponse.parse({
    events,
    mentor: mentor && { name: mentor.full_name, title: mentor.title, schedulingUrl: mentor.scheduling_url },
  });
}

async function getFeedbackList(sql: Sql, studentId: string): Promise<FeedbackListResponse> {
  const rows = await repo.listFeedback(sql, studentId);
  return feedbackListResponse.parse({ feedback: rows.map(toFeedback) });
}

async function getFeedback(sql: Sql, studentId: string, id: string): Promise<FeedbackResponse> {
  const [row] = await repo.listFeedback(sql, studentId, id);
  // Someone else's review, a draft and a made-up id all look the same.
  if (!row) throw AppError.notFound('Feedback not found');
  return feedbackResponse.parse(toFeedback(row));
}

async function getFeedbackFile(sql: Sql, storage: Storage, studentId: string, id: string): Promise<FileLink> {
  const [row] = await repo.listFeedback(sql, studentId, id);
  if (!row?.feedback_file_path || !row.feedback_file_name) throw AppError.notFound('File not found');
  return storage.createDownload('feedback', row.feedback_file_path, row.feedback_file_name);
}

async function getSchools(sql: Sql): Promise<SchoolsResponse> {
  const rows = await repo.listSchools(sql);
  return schoolsResponse.parse({
    schools: rows.map(({ latitude, longitude, verified_at, ...school }) => ({
      ...school,
      coordinates: latitude === null || longitude === null ? null : { lat: latitude, lon: longitude },
      verifiedAt: verified_at,
    })),
  });
}

async function loadAssignments(sql: Sql, studentId: string, access: repo.AccessRow) {
  if (!access.cohort_id) return [];
  const rows = await repo.listAssignments(sql, studentId, access.cohort_id, openModules(access));
  const now = new Date();
  return rows.map((row) => {
    const status = assignmentStatus(row, now);
    return {
      id: row.id,
      title: row.title,
      moduleSlug: row.module_slug,
      instructions: row.instructions,
      answerSpec: row.answer_spec,
      status,
      canSubmit: !WAITING_OR_DONE.includes(status),
      dueAt: row.due_at?.toISOString() ?? null,
      submittedAt: row.submitted_at?.toISOString() ?? null,
      reviewedAt: row.reviewed_at?.toISOString() ?? null,
      feedbackId: row.review_status === 'completed' ? row.review_id : null,
    };
  });
}

/** Events carry join links, so a sign-up without a seat gets none. */
async function loadEvents(sql: Sql, access: repo.AccessRow) {
  if (!access.cohort_id) return [];
  const rows = await repo.listEvents(sql, openModules(access), access.track);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    kind: row.kind,
    moduleSlug: row.module_slug,
    track: row.track,
    startsAt: row.starts_at.toISOString(),
    durationMin: row.duration_min,
    joinUrl: row.join_url,
  }));
}

export function assignmentStatus(
  {
    submitted_at,
    review_status,
    due_at,
    needs_review,
  }: Pick<repo.AssignmentRow, 'submitted_at' | 'review_status' | 'due_at' | 'needs_review'>,
  now: Date,
): AssignmentStatus {
  if (submitted_at) {
    switch (review_status) {
      case 'completed':
        return 'feedback-ready';
      case 'cancelled':
        // The round was returned (D16), so the student can send it again.
        return 'revise';
      case null:
        return needs_review ? 'submitted' : 'completed';
      default:
        return 'in-review';
    }
  }
  if (!due_at) return 'not-started';
  const left = due_at.getTime() - now.getTime();
  if (left < 0) return 'overdue';
  return left <= DUE_SOON_MS ? 'due-soon' : 'not-started';
}

export function moduleProgress(
  { slug, chapter_slugs, completed }: repo.ModuleProgressRow,
  open: boolean,
): HomeResponse['modules'][number] {
  const left = chapter_slugs.filter((chapter) => !completed.includes(chapter));
  const total = chapter_slugs.length;
  const done = total - left.length;
  const status = !open ? 'available' : done === 0 ? 'enrolled' : left.length === 0 ? 'complete' : 'in-progress';
  return { slug, status, done, total, nextChapter: (open && left[0]) || null };
}

function toFeedback(row: repo.FeedbackRow): FeedbackResponse {
  return {
    id: row.id,
    assignmentId: row.assignment_id,
    assignmentTitle: row.assignment_title,
    moduleSlug: row.module_slug,
    reviewer: row.reviewer,
    reviewerTitle: row.reviewer_title,
    completedAt: row.completed_at.toISOString(),
    scores: row.scores,
    strengths: row.strengths,
    priorities: row.priorities,
    followUp: row.follow_up,
    feedbackFileName: row.feedback_file_name,
  };
}
