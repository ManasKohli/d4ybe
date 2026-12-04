import type { Db } from '../../db/client.js';

/** Orientation done and the confidentiality agreement signed. */
export async function isCleared(sql: Db, mentorId: string): Promise<boolean> {
  const rows = await sql`
    select 1 from public.mentor_profiles
    where user_id = ${mentorId} and orientation_done_at is not null and confidentiality_signed_at is not null
  `;
  return rows.length > 0;
}

export interface ReviewRow {
  id: string;
  status: 'assigned' | 'in_progress' | 'completed';
  due_at: Date;
  submission_id: string;
  submitted_at: Date;
  note: string | null;
  title: string;
  module_slug: string;
  student_id: string;
  student: string | null;
  track: 'Canada' | 'US' | null;
  criteria: string[];
  scores: Record<string, number>;
  strengths: string | null;
  priorities: string[];
  follow_up: string | null;
  feedback_file_name: string | null;
}

/** The mentor's own reviews: the open ones, or one by id. Never reviews that were moved away or cancelled. */
export async function listReviews(sql: Db, mentorId: string, reviewId?: string): Promise<ReviewRow[]> {
  return sql<ReviewRow[]>`
    select r.id, r.status, r.due_at, r.submission_id, s.submitted_at, s.note, a.title, a.module_slug,
           s.student_id, p.full_name as student, sp.track, m.rubric_criteria as criteria,
           r.scores, r.strengths, r.priorities, r.follow_up, r.feedback_file_name
    from public.reviews r
    join public.submissions s on s.id = r.submission_id
    join public.assignments a on a.id = s.assignment_id
    join public.program_modules m on m.slug = a.module_slug
    join public.profiles p on p.id = s.student_id
    left join public.student_profiles sp on sp.user_id = s.student_id
    where r.mentor_id = ${mentorId}
      and ${reviewId ? sql`r.id = ${reviewId} and r.status in ('assigned', 'in_progress', 'completed')` : sql`r.status in ('assigned', 'in_progress')`}
    order by r.due_at, r.id
  `;
}

export interface AnswerRow {
  id: string;
  kind: 'file' | 'video_link' | 'text';
  label: string;
  storage_path: string | null;
  file_name: string | null;
  video_url: string | null;
  body: string | null;
}

export async function listAnswers(sql: Db, submissionId: string): Promise<AnswerRow[]> {
  return sql<AnswerRow[]>`
    select id, kind, label, storage_path, file_name, video_url, body
    from public.submission_items where submission_id = ${submissionId} order by sort_order
  `;
}

export interface ReviewContent {
  status: 'in_progress' | 'completed';
  scores: Record<string, number>;
  strengths: string | null;
  priorities: string[];
  follow_up: string | null;
  /** Undefined keeps the file already saved; null removes it. */
  file: { path: string; name: string } | null | undefined;
}

/** False when the review is no longer this mentor's to change: completed, moved or cancelled meanwhile. */
export async function saveReview(sql: Db, mentorId: string, id: string, review: ReviewContent): Promise<boolean> {
  const rows = await sql`
    update public.reviews set
      status = ${review.status},
      completed_at = case when ${review.status} = 'completed' then now() end,
      scores = ${sql.json(review.scores)},
      strengths = ${review.strengths},
      priorities = ${review.priorities},
      follow_up = ${review.follow_up}
      ${review.file === undefined ? sql`` : sql`, feedback_file_path = ${review.file?.path ?? null}, feedback_file_name = ${review.file?.name ?? null}`}
    where id = ${id} and mentor_id = ${mentorId} and status in ('assigned', 'in_progress')
    returning id
  `;
  return rows.length > 0;
}

export interface NewHours {
  date: string | null;
  activity: string;
  hours: number;
  studentId: string | null;
  reviewId: string | null;
}

/** No date means today, in Toronto. A review that was reopened and completed again keeps its one entry. */
export async function saveHours(sql: Db, mentorId: string, entry: NewHours): Promise<void> {
  await sql`
    insert into public.volunteer_hours (mentor_id, date, activity, student_id, hours, source, review_id)
    values (
      ${mentorId}, coalesce(${entry.date}::date, (now() at time zone 'America/Toronto')::date), ${entry.activity},
      ${entry.studentId}, ${entry.hours}, ${entry.reviewId ? 'review' : 'manual'}, ${entry.reviewId}
    )
    on conflict (review_id) where review_id is not null do nothing
  `;
}

export interface HoursRow {
  id: string;
  date: string;
  activity: string;
  student: string | null;
  hours: number;
  source: 'review' | 'manual';
}

export async function listHours(sql: Db, mentorId: string): Promise<HoursRow[]> {
  return sql<HoursRow[]>`
    select h.id, h.date::text as date, h.activity, p.full_name as student, h.hours::float8 as hours, h.source
    from public.volunteer_hours h
    left join public.profiles p on p.id = h.student_id
    where h.mentor_id = ${mentorId}
    order by h.date desc, h.created_at desc, h.id
  `;
}

export interface MonthRow {
  reviews: number;
  review_limit: number;
  hours: number;
}

/** This calendar month in Toronto: reviews given to the mentor, against their limit, and hours logged. */
export async function findMonth(sql: Db, mentorId: string): Promise<MonthRow> {
  const [row] = await sql<[MonthRow]>`
    with month as (select date_trunc('month', now() at time zone 'America/Toronto') as start)
    select
      (select count(*)::int from public.reviews
       where mentor_id = ${mentorId} and status not in ('reassigned', 'cancelled')
         and assigned_at >= month.start at time zone 'America/Toronto') as reviews,
      coalesce((select monthly_review_limit from public.mentor_profiles where user_id = ${mentorId}), 0) as review_limit,
      (select coalesce(sum(hours), 0)::float8 from public.volunteer_hours
       where mentor_id = ${mentorId} and date >= month.start::date) as hours
    from month
  `;
  return row;
}
