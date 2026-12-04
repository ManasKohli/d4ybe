import type { Sql } from '../../db/client.js';
import { AppError } from '../../errors/app-error.js';
import * as repo from './student.repository.js';
import { progressResponse, type ProgressBody, type ProgressResponse } from './student.schemas.js';

/** Comes with a seat rather than an enrollment (docs/architecture.md section 8, D39). */
const SEAT_MODULE = 'start-here';

export type StudentService = ReturnType<typeof createStudentService>;

export function createStudentService(sql: Sql) {
  return {
    completeChapter: (studentId: string, body: ProgressBody) => completeChapter(sql, studentId, body),
  };
}

async function completeChapter(
  sql: Sql,
  studentId: string,
  { moduleSlug, chapterSlug }: ProgressBody,
): Promise<ProgressResponse> {
  const access = await repo.findChapterAccess(sql, studentId, moduleSlug, chapterSlug);
  if (!access?.chapter_exists) throw AppError.badRequest('Unknown module or chapter');
  const allowed = access.enrolled || (moduleSlug === SEAT_MODULE && access.has_seat);
  if (!allowed) throw AppError.forbidden('You do not have access to this module');

  const completedAt = await repo.saveProgress(sql, studentId, moduleSlug, chapterSlug);
  return progressResponse.parse({ moduleSlug, chapterSlug, completedAt: completedAt.toISOString() });
}
