import type { Db, Sql } from '../../db/client.js';

type Track = 'Canada' | 'US';

export interface AccessRow {
  cohort_id: string | null;
  track: Track | null;
  /** The primary mentor, if they can take new work. */
  mentor_id: string | null;
  enrolled: string[];
}

/** What decides which modules a student can open. Always one row. */
export async function findAccess(sql: Db, studentId: string): Promise<AccessRow> {
  const [row] = await sql<[AccessRow]>`
    select s.cohort_id, s.track,
           (
             select m.user_id from public.mentor_profiles m
             join auth.users a on a.id = m.user_id
             where m.user_id = s.primary_mentor_id and m.status = 'active'
               and (a.banned_until is null or a.banned_until <= now())
           ) as mentor_id,
           array(select e.module_slug from public.enrollments e where e.student_id = u.id) as enrolled
    from (select ${studentId}::uuid as id) u
    left join public.student_profiles s on s.user_id = u.id
  `;
  return row;
}

export async function chapterExists(sql: Sql, moduleSlug: string, chapterSlug: string): Promise<boolean> {
  const rows = await sql`
    select 1 from public.program_modules where slug = ${moduleSlug} and ${chapterSlug} = any (chapter_slugs)
  `;
  return rows.length > 0;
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

export interface ModuleProgressRow {
  slug: string;
  chapter_slugs: string[];
  completed: string[];
}

export async function listModuleProgress(sql: Sql, studentId: string): Promise<ModuleProgressRow[]> {
  return sql<ModuleProgressRow[]>`
    select m.slug, m.chapter_slugs,
           array(
             select p.chapter_slug from public.chapter_progress p
             where p.student_id = ${studentId} and p.module_slug = m.slug
           ) as completed
    from public.program_modules m
    order by m.sort_order
  `;
}

export interface AssignmentRow {
  id: string;
  title: string;
  module_slug: string;
  instructions: string | null;
  answer_spec: ('file' | 'video_link' | 'text')[];
  due_at: Date | null;
  needs_review: boolean;
  /** The student's latest version; null before they submit. */
  version: number | null;
  submitted_at: Date | null;
  review_id: string | null;
  review_status: 'assigned' | 'in_progress' | 'completed' | 'cancelled' | null;
  reviewed_at: Date | null;
}

/** The cohort's assignments, each with the student's latest version and its current review. */
export async function listAssignments(
  sql: Db,
  studentId: string,
  cohortId: string,
  modules: string[],
): Promise<AssignmentRow[]> {
  return sql<AssignmentRow[]>`
    select a.id, a.title, a.module_slug, a.instructions, a.answer_spec, a.due_at, a.needs_review,
           s.version, s.submitted_at, r.id as review_id, r.status as review_status, r.completed_at as reviewed_at
    from public.assignments a
    left join lateral (
      select id, version, submitted_at from public.submissions
      where assignment_id = a.id and student_id = ${studentId}
      order by version desc limit 1
    ) s on true
    left join lateral (
      -- 'reassigned' rows are history; a cancelled review counts only when no live one replaced it.
      select id, status, completed_at from public.reviews
      where submission_id = s.id and status <> 'reassigned'
      order by status = 'cancelled', assigned_at desc limit 1
    ) r on true
    where a.cohort_id = ${cohortId} and a.module_slug = any (${modules})
    order by a.due_at nulls last, a.created_at, a.id
  `;
}

export interface NewSubmission {
  assignmentId: string;
  studentId: string;
  version: number;
  note: string | null;
  items: {
    kind: 'file' | 'video_link' | 'text';
    label: string;
    storage_path: string | null;
    file_name: string | null;
    video_url: string | null;
    body: string | null;
  }[];
}

export async function saveSubmission(sql: Db, submission: NewSubmission): Promise<{ id: string; submitted_at: Date }> {
  const [row] = await sql<[{ id: string; submitted_at: Date }]>`
    insert into public.submissions (assignment_id, student_id, version, note)
    values (${submission.assignmentId}, ${submission.studentId}, ${submission.version}, ${submission.note})
    returning id, submitted_at
  `;
  const items = submission.items.map((item, index) => ({ ...item, submission_id: row.id, sort_order: index }));
  await sql`insert into public.submission_items ${sql(items)}`;
  return row;
}

/** Due a week after the work was sent (D16). */
export async function createReview(sql: Db, submissionId: string, mentorId: string): Promise<string> {
  const [row] = await sql<[{ id: string }]>`
    insert into public.reviews (submission_id, mentor_id, due_at)
    values (${submissionId}, ${mentorId}, now() + interval '7 days')
    returning id
  `;
  return row.id;
}

export interface EventRow {
  id: string;
  title: string;
  kind: 'live' | 'group' | 'drop-in';
  module_slug: string | null;
  track: Track | null;
  starts_at: Date;
  duration_min: number;
  join_url: string | null;
}

/** Events that haven't ended, for these modules (or none in particular) and this track. */
export async function listEvents(sql: Sql, modules: string[], track: Track | null): Promise<EventRow[]> {
  return sql<EventRow[]>`
    select id, title, kind, module_slug, track, starts_at, duration_min, join_url
    from public.events
    where starts_at + make_interval(mins => duration_min) > now()
      and (module_slug is null or module_slug = any (${modules}))
      and (track is null or ${track}::text is null or track = ${track})
    order by starts_at, id
  `;
}

export interface MentorRow {
  full_name: string | null;
  title: string | null;
  scheduling_url: string | null;
}

/** The student's primary mentor. No booking link unless the mentor is active. */
export async function findMentor(sql: Sql, studentId: string): Promise<MentorRow | null> {
  const [row] = await sql<MentorRow[]>`
    select p.full_name, m.title, case when m.status = 'active' then m.scheduling_url end as scheduling_url
    from public.student_profiles s
    join public.profiles p on p.id = s.primary_mentor_id
    left join public.mentor_profiles m on m.user_id = p.id
    where s.user_id = ${studentId}
  `;
  return row ?? null;
}

export interface FeedbackRow {
  id: string;
  assignment_id: string;
  assignment_title: string;
  module_slug: string;
  reviewer: string | null;
  reviewer_title: string | null;
  completed_at: Date;
  scores: Record<string, number>;
  strengths: string | null;
  priorities: string[];
  follow_up: string | null;
  feedback_file_path: string | null;
  feedback_file_name: string | null;
}

/** The student's own completed reviews, newest first. Drafts never leave the mentor's side. */
export async function listFeedback(sql: Sql, studentId: string, reviewId?: string): Promise<FeedbackRow[]> {
  return sql<FeedbackRow[]>`
    select r.id, a.id as assignment_id, a.title as assignment_title, a.module_slug,
           p.full_name as reviewer, m.title as reviewer_title, r.completed_at,
           r.scores, r.strengths, r.priorities, r.follow_up, r.feedback_file_path, r.feedback_file_name
    from public.reviews r
    join public.submissions s on s.id = r.submission_id
    join public.assignments a on a.id = s.assignment_id
    join public.profiles p on p.id = r.mentor_id
    left join public.mentor_profiles m on m.user_id = r.mentor_id
    where s.student_id = ${studentId} and r.status = 'completed'
      ${reviewId ? sql`and r.id = ${reviewId}` : sql``}
    order by r.completed_at desc, r.id
  `;
}

export interface SchoolRow {
  id: string;
  name: string;
  place: string;
  degree: string;
  country: Track;
  casper: boolean;
  interview: string | null;
  url: string | null;
  latitude: number | null;
  longitude: number | null;
  facts: unknown;
  verified_at: string | null;
}

export async function listSchools(sql: Sql): Promise<SchoolRow[]> {
  return sql<SchoolRow[]>`
    select id, name, place, degree, country, casper, interview, url,
           latitude::float8 as latitude, longitude::float8 as longitude, facts, verified_at::text as verified_at
    from public.schools
    order by country, name, place
  `;
}
