import type { Sql } from '../../db/client.js';
import { AppError } from '../../errors/app-error.js';
import { uploadedFileName, type FileLink, type Storage, type UploadTarget } from '../../lib/storage.js';
import * as repo from './mentor.repository.js';
import {
  dashboardResponse,
  hoursResponse,
  reviewResponse,
  reviewsResponse,
  type CompleteBody,
  type DashboardResponse,
  type DraftBody,
  type HoursBody,
  type HoursResponse,
  type ReviewResponse,
  type ReviewsResponse,
} from './mentor.schemas.js';

/** What one completed review adds to the volunteer record. Placeholder until D4Y confirms it. */
const REVIEW_HOURS = 1.5;

const DAY_MS = 24 * 60 * 60 * 1000;

export type MentorService = ReturnType<typeof createMentorService>;

export function createMentorService(sql: Sql, storage: Storage) {
  return {
    /** Mentors see student work only after orientation and a signed confidentiality agreement. */
    requireCleared: async (mentorId: string): Promise<void> => {
      if (!(await repo.isCleared(sql, mentorId))) {
        throw new AppError(403, 'mentor_not_cleared', 'Finish orientation and sign the confidentiality agreement first');
      }
    },
    getDashboard: (mentorId: string) => getDashboard(sql, mentorId),
    getReviews: (mentorId: string) => getReviews(sql, mentorId),
    getReview: (mentorId: string, id: string) => getReview(sql, mentorId, id),
    getAnswerFile: (mentorId: string, id: string, answerId: string) => getAnswerFile(sql, storage, mentorId, id, answerId),
    createFeedbackUpload: (mentorId: string, id: string, fileName: string) =>
      createFeedbackUpload(sql, storage, mentorId, id, fileName),
    saveDraft: (mentorId: string, id: string, body: DraftBody) => saveDraft(sql, storage, mentorId, id, body),
    complete: (mentorId: string, id: string, body: CompleteBody) => complete(sql, storage, mentorId, id, body),
    getHours: (mentorId: string) => getHours(sql, mentorId),
    logHours: (mentorId: string, body: HoursBody) => logHours(sql, mentorId, body),
  };
}

async function getDashboard(sql: Sql, mentorId: string): Promise<DashboardResponse> {
  const [{ reviews }, month] = await Promise.all([getReviews(sql, mentorId), repo.findMonth(sql, mentorId)]);
  return dashboardResponse.parse({
    reviews,
    thisMonth: { reviews: month.reviews, reviewLimit: month.review_limit, hours: month.hours },
  });
}

async function getReviews(sql: Sql, mentorId: string): Promise<ReviewsResponse> {
  const rows = await repo.listReviews(sql, mentorId);
  return reviewsResponse.parse({ reviews: rows.map((row) => toQueueItem(row)) });
}

async function getReview(sql: Sql, mentorId: string, id: string): Promise<ReviewResponse> {
  const row = await findReview(sql, mentorId, id);
  const answers = await repo.listAnswers(sql, row.submission_id);
  return reviewResponse.parse({
    ...toQueueItem(row),
    note: row.note,
    answers: answers.map((answer) => ({
      id: answer.id,
      kind: answer.kind,
      label: answer.label,
      fileName: answer.file_name,
      videoUrl: answer.video_url,
      body: answer.body,
    })),
    criteria: row.criteria,
    scores: row.scores,
    strengths: row.strengths,
    priorities: row.priorities,
    followUp: row.follow_up,
    feedbackFileName: row.feedback_file_name,
  });
}

async function getAnswerFile(
  sql: Sql,
  storage: Storage,
  mentorId: string,
  id: string,
  answerId: string,
): Promise<FileLink> {
  const { submission_id } = await findReview(sql, mentorId, id);
  const answer = (await repo.listAnswers(sql, submission_id)).find((row) => row.id === answerId.toLowerCase());
  if (!answer?.storage_path || !answer.file_name) throw AppError.notFound('File not found');
  return storage.createDownload('submissions', answer.storage_path, answer.file_name);
}

async function createFeedbackUpload(
  sql: Sql,
  storage: Storage,
  mentorId: string,
  id: string,
  fileName: string,
): Promise<UploadTarget> {
  const review = await findOpenReview(sql, mentorId, id);
  return storage.createUpload('feedback', review.id, fileName);
}

async function saveDraft(
  sql: Sql,
  storage: Storage,
  mentorId: string,
  id: string,
  body: DraftBody,
): Promise<ReviewResponse> {
  const review = await findOpenReview(sql, mentorId, id);
  if (!Object.keys(body.scores).every((name) => review.criteria.includes(name))) {
    throw AppError.badRequest('A score is for a criterion this rubric doesn’t have');
  }
  const saved = await repo.saveReview(sql, mentorId, id, {
    ...toContent(body),
    status: 'in_progress',
    file: await findUpload(storage, review.id, body.feedbackFilePath),
  });
  if (!saved) throw reviewClosed();
  return getReview(sql, mentorId, id);
}

/** Sends the feedback to the student and logs the mentor's hours, together or not at all. */
async function complete(
  sql: Sql,
  storage: Storage,
  mentorId: string,
  id: string,
  body: CompleteBody,
): Promise<ReviewResponse> {
  const review = await findOpenReview(sql, mentorId, id);
  const scored = Object.keys(body.scores);
  if (scored.length !== review.criteria.length || !review.criteria.every((name) => scored.includes(name))) {
    throw AppError.badRequest('Score every criterion in the rubric');
  }

  const file = await findUpload(storage, review.id, body.feedbackFilePath);
  await sql.begin(async (tx) => {
    const saved = await repo.saveReview(tx, mentorId, id, {
      ...toContent(body),
      status: 'completed',
      file,
    });
    if (!saved) throw reviewClosed();
    await repo.saveHours(tx, mentorId, {
      date: null,
      activity: `Review: ${review.title}`.slice(0, 200),
      hours: REVIEW_HOURS,
      studentId: review.student_id,
      reviewId: review.id,
    });
  });
  return getReview(sql, mentorId, id);
}

/** The commented document, once it's really in this review's folder. */
async function findUpload(storage: Storage, reviewId: string, path: string | null | undefined) {
  if (!path) return path === undefined ? undefined : null;
  const name = uploadedFileName(reviewId, path);
  if (!name || !(await storage.exists('feedback', path))) {
    throw AppError.badRequest('That upload didn’t finish. Choose the file again.');
  }
  return { path, name };
}

async function getHours(sql: Sql, mentorId: string): Promise<HoursResponse> {
  return hoursResponse.parse({ entries: await repo.listHours(sql, mentorId) });
}

async function logHours(sql: Sql, mentorId: string, { date, activity, hours }: HoursBody): Promise<HoursResponse> {
  // A day of slack, so it's never already tomorrow for the mentor.
  if (Date.parse(date) > Date.now() + DAY_MS) throw AppError.badRequest('The date is in the future');
  await repo.saveHours(sql, mentorId, { date, activity, hours, studentId: null, reviewId: null });
  return getHours(sql, mentorId);
}

/** Someone else's review and a made-up id look the same. */
async function findReview(sql: Sql, mentorId: string, id: string): Promise<repo.ReviewRow> {
  const [row] = await repo.listReviews(sql, mentorId, id);
  if (!row) throw AppError.notFound('Review not found');
  return row;
}

async function findOpenReview(sql: Sql, mentorId: string, id: string): Promise<repo.ReviewRow> {
  const row = await findReview(sql, mentorId, id);
  if (row.status === 'completed') throw reviewClosed();
  return row;
}

const reviewClosed = () => new AppError(409, 'review_closed', 'This review can no longer be changed');

function toContent({ scores, strengths, priorities, followUp }: DraftBody) {
  return { scores, strengths: strengths || null, priorities, follow_up: followUp || null };
}

function toQueueItem(row: repo.ReviewRow): ReviewsResponse['reviews'][number] {
  return {
    id: row.id,
    student: row.student,
    track: row.track,
    title: row.title,
    moduleSlug: row.module_slug,
    submittedAt: row.submitted_at.toISOString(),
    dueAt: row.due_at.toISOString(),
    status: reviewStatus(row, new Date()),
  };
}

export function reviewStatus(
  { status, due_at }: Pick<repo.ReviewRow, 'status' | 'due_at'>,
  now: Date,
): ReviewsResponse['reviews'][number]['status'] {
  if (status === 'completed') return 'completed';
  const left = due_at.getTime() - now.getTime();
  if (left < 0) return 'overdue';
  if (status === 'in_progress') return 'in-review';
  return left <= 3 * DAY_MS ? 'due-soon' : 'new';
}
