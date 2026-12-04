import type { Sql } from '../../db/client.js';

export interface ChapterAccessRow {
  chapter_exists: boolean;
  enrolled: boolean;
  has_seat: boolean;
}

/** Null when the module doesn't exist. */
export async function findChapterAccess(
  sql: Sql,
  studentId: string,
  moduleSlug: string,
  chapterSlug: string,
): Promise<ChapterAccessRow | null> {
  const [row] = await sql<ChapterAccessRow[]>`
    select
      ${chapterSlug} = any (m.chapter_slugs) as chapter_exists,
      exists (
        select 1 from public.enrollments e where e.student_id = ${studentId} and e.module_slug = m.slug
      ) as enrolled,
      exists (
        select 1 from public.student_profiles s where s.user_id = ${studentId} and s.cohort_id is not null
      ) as has_seat
    from public.program_modules m
    where m.slug = ${moduleSlug}
  `;
  return row ?? null;
}

/** Idempotent: a repeat keeps and returns the first completion time. */
export async function saveProgress(sql: Sql, studentId: string, moduleSlug: string, chapterSlug: string): Promise<Date> {
  const [row] = await sql<[{ completed_at: Date }]>`
    insert into public.chapter_progress as p (student_id, module_slug, chapter_slug)
    values (${studentId}, ${moduleSlug}, ${chapterSlug})
    on conflict (student_id, module_slug, chapter_slug) do update set completed_at = p.completed_at
    returning completed_at
  `;
  return row.completed_at;
}
