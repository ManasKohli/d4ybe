import type { Db } from '../../db/client.js';

type Track = 'Canada' | 'US';
type MentorStatus = 'onboarding' | 'active' | 'paused';

// ---- overview ----

export interface CohortRow {
  id: string;
  name: string;
  capacity: number;
  seats_held: number;
  starts_on: string | null;
  ends_on: string | null;
  is_open: boolean;
}

/** Seats held as checkout counts them (D14): members plus non-members with an open checkout. */
export async function listCohorts(sql: Db): Promise<CohortRow[]> {
  return sql<CohortRow[]>`
    select c.id, c.name, c.capacity, c.starts_on::text as starts_on, c.ends_on::text as ends_on, c.is_open,
           (select count(*) from public.student_profiles s where s.cohort_id = c.id)::int
           + (select count(distinct o.user_id) from public.orders o
              where o.cohort_id = c.id and o.status = 'pending' and o.expires_at > now()
                and not exists (
                  select 1 from public.student_profiles s where s.user_id = o.user_id and s.cohort_id = c.id
                ))::int as seats_held
    from public.cohorts c
    order by c.starts_on desc nulls last, c.created_at desc
  `;
}

export interface CountsRow {
  students: number;
  students_with_seat: number;
  mentors_active: number;
  mentors_onboarding: number;
  mentors_paused: number;
  completed_this_month: number;
  pending_invites: number;
}

export async function findCounts(sql: Db): Promise<CountsRow> {
  const [row] = await sql<[CountsRow]>`
    select
      (select count(*) from public.student_profiles)::int as students,
      (select count(*) from public.student_profiles where cohort_id is not null)::int as students_with_seat,
      (select count(*) from public.mentor_profiles where status = 'active')::int as mentors_active,
      (select count(*) from public.mentor_profiles where status = 'onboarding')::int as mentors_onboarding,
      (select count(*) from public.mentor_profiles where status = 'paused')::int as mentors_paused,
      (select count(*) from public.reviews
       where status = 'completed'
         and completed_at >= date_trunc('month', now() at time zone 'America/Toronto') at time zone 'America/Toronto'
      )::int as completed_this_month,
      (select count(*) from public.invites where accepted_at is null)::int as pending_invites
  `;
  return row;
}

// ---- students ----

export interface StudentRow {
  id: string;
  name: string | null;
  email: string;
  track: Track | null;
  cycle: string | null;
  cohort_id: string | null;
  cohort_name: string | null;
  mentor_id: string | null;
  mentor_name: string | null;
  enrolled: string[];
  completed: number;
  review_credits: number;
  one_on_one_credits: number;
  joined_at: Date;
}

/** Every student, or one by id. */
export async function listStudents(sql: Db, studentId?: string): Promise<StudentRow[]> {
  return sql<StudentRow[]>`
    select p.id, p.full_name as name, p.email, s.track, s.cycle, s.cohort_id, c.name as cohort_name,
           s.primary_mentor_id as mentor_id, mp.full_name as mentor_name,
           array(
             select e.module_slug from public.enrollments e
             join public.program_modules m on m.slug = e.module_slug
             where e.student_id = p.id order by m.sort_order
           ) as enrolled,
           (
             select count(*) from public.enrollments e
             join public.program_modules m on m.slug = e.module_slug
             where e.student_id = p.id and cardinality(m.chapter_slugs) > 0
               and m.chapter_slugs <@ array(
                 select cp.chapter_slug from public.chapter_progress cp
                 where cp.student_id = p.id and cp.module_slug = m.slug
               )
           )::int as completed,
           (select coalesce(sum(delta), 0) from public.credit_ledger l
            where l.student_id = p.id and l.kind = 'review')::int as review_credits,
           (select coalesce(sum(delta), 0) from public.credit_ledger l
            where l.student_id = p.id and l.kind = 'one_on_one')::int as one_on_one_credits,
           p.created_at as joined_at
    from public.student_profiles s
    join public.profiles p on p.id = s.user_id
    left join public.cohorts c on c.id = s.cohort_id
    left join public.profiles mp on mp.id = s.primary_mentor_id
    where ${studentId ? sql`s.user_id = ${studentId}` : sql`true`}
    order by p.full_name nulls last, p.email
  `;
}

export async function setPrimaryMentor(sql: Db, studentId: string, mentorId: string | null): Promise<void> {
  await sql`update public.student_profiles set primary_mentor_id = ${mentorId} where user_id = ${studentId}`;
}

// ---- mentors ----

export interface MentorRow {
  id: string;
  name: string | null;
  email: string;
  title: string | null;
  status: MentorStatus;
  orientation_done_at: Date | null;
  confidentiality_signed_at: Date | null;
  scheduling_url: string | null;
  students: number;
  open_reviews: number;
  reviews_this_month: number;
  monthly_review_limit: number;
  monthly_session_limit: number;
  hours: number;
  /** Mentor status says active and the Auth account isn't banned: they can take new work. */
  can_take_work: boolean;
}

/** Every mentor, or one by id. A month is a Toronto calendar month, as on the mentor dashboard. */
export async function listMentors(sql: Db, mentorId?: string): Promise<MentorRow[]> {
  return sql<MentorRow[]>`
    with month as (select date_trunc('month', now() at time zone 'America/Toronto') at time zone 'America/Toronto' as start)
    select p.id, p.full_name as name, p.email, m.title, m.status, m.orientation_done_at, m.confidentiality_signed_at,
           m.scheduling_url, m.monthly_review_limit, m.monthly_session_limit,
           (select count(*) from public.student_profiles s where s.primary_mentor_id = p.id)::int as students,
           (select count(*) from public.reviews r
            where r.mentor_id = p.id and r.status in ('assigned', 'in_progress'))::int as open_reviews,
           (select count(*) from public.reviews r, month
            where r.mentor_id = p.id and r.status not in ('reassigned', 'cancelled')
              and r.assigned_at >= month.start)::int as reviews_this_month,
           (select coalesce(sum(h.hours), 0) from public.volunteer_hours h where h.mentor_id = p.id)::float8 as hours,
           (m.status = 'active' and (a.banned_until is null or a.banned_until <= now())) as can_take_work
    from public.mentor_profiles m
    join public.profiles p on p.id = m.user_id
    join auth.users a on a.id = m.user_id
    where ${mentorId ? sql`m.user_id = ${mentorId}` : sql`true`}
    order by p.full_name nulls last, p.email
  `;
}

export interface MentorChanges {
  title?: string | null;
  status?: MentorStatus;
  orientation_done_at?: Date | null;
  confidentiality_signed_at?: Date | null;
  scheduling_url?: string | null;
  monthly_review_limit?: number;
  monthly_session_limit?: number;
}

export async function updateMentor(sql: Db, mentorId: string, changes: MentorChanges): Promise<void> {
  const columns = Object.keys(changes) as (keyof MentorChanges)[];
  if (columns.length === 0) return;
  await sql`update public.mentor_profiles set ${sql(changes, columns)} where user_id = ${mentorId}`;
}

export interface InviteRow {
  email: string;
  role: 'mentor' | 'admin';
  created_at: Date;
}

export async function listPendingInvites(sql: Db): Promise<InviteRow[]> {
  return sql<InviteRow[]>`
    select email, role, created_at from public.invites where accepted_at is null order by created_at desc
  `;
}

export interface AccountRow {
  role: 'student' | 'mentor' | 'admin';
  confirmed: boolean;
  invited: boolean;
}

/** The account already registered for an address, if any. */
export async function findAccount(sql: Db, email: string): Promise<AccountRow | null> {
  const [row] = await sql<[AccountRow?]>`
    select p.role, a.email_confirmed_at is not null as confirmed, a.invited_at is not null as invited
    from public.profiles p
    join auth.users a on a.id = p.id
    where p.email = ${email}
  `;
  return row ?? null;
}

/**
 * Writes the invite before Supabase creates the account, so the signup trigger finds the role
 * (D23). A fresh invite replaces an old one, including one accepted by an account since deleted.
 */
export async function saveInvite(sql: Db, email: string, role: 'mentor' | 'admin', invitedBy: string): Promise<InviteRow> {
  const [row] = await sql<[InviteRow]>`
    insert into public.invites (email, role, invited_by) values (${email}, ${role}, ${invitedBy})
    on conflict (email) do update
      set role = excluded.role, invited_by = excluded.invited_by, created_at = now(), accepted_at = null
    returning email, role, created_at
  `;
  return row;
}

export async function findInvite(sql: Db, email: string): Promise<InviteRow | null> {
  const [row] = await sql<[InviteRow?]>`select email, role, created_at from public.invites where email = ${email}`;
  return row ?? null;
}

/** After Supabase refused to send it: no pending invite should outlive the link it never sent. */
export async function deletePendingInvite(sql: Db, email: string): Promise<void> {
  await sql`delete from public.invites where email = ${email} and accepted_at is null`;
}

// ---- reviews ----

export interface ReviewRow {
  id: string;
  student_id: string;
  student_name: string | null;
  mentor_id: string;
  mentor_name: string | null;
  title: string;
  module_slug: string;
  status: 'assigned' | 'in_progress';
  submission_id: string;
  submitted_at: Date;
  assigned_at: Date;
  due_at: Date;
}

/** Open reviews, the one submitted first at the top; or one open review by id. */
export async function listOpenReviews(sql: Db, reviewId?: string): Promise<ReviewRow[]> {
  return sql<ReviewRow[]>`
    select r.id, s.student_id, sp.full_name as student_name, r.mentor_id, mp.full_name as mentor_name,
           a.title, a.module_slug, r.status, r.submission_id, s.submitted_at, r.assigned_at, r.due_at
    from public.reviews r
    join public.submissions s on s.id = r.submission_id
    join public.assignments a on a.id = s.assignment_id
    join public.profiles sp on sp.id = s.student_id
    join public.profiles mp on mp.id = r.mentor_id
    where r.status in ('assigned', 'in_progress') ${reviewId ? sql`and r.id = ${reviewId}` : sql``}
    order by s.submitted_at, r.id
  `;
}

/** False when the review was no longer open: someone completed, moved or cancelled it meanwhile. */
export async function closeReview(sql: Db, reviewId: string, status: 'reassigned' | 'cancelled'): Promise<boolean> {
  const rows = await sql`
    update public.reviews set status = ${status}
    where id = ${reviewId} and status in ('assigned', 'in_progress')
    returning id
  `;
  return rows.length > 0;
}

export async function insertReview(sql: Db, submissionId: string, mentorId: string, dueAt: Date): Promise<string> {
  const [row] = await sql<[{ id: string }]>`
    insert into public.reviews (submission_id, mentor_id, due_at) values (${submissionId}, ${mentorId}, ${dueAt})
    returning id
  `;
  return row.id;
}

// ---- audit ----

export async function audit(
  sql: Db,
  actorId: string,
  action: string,
  target: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await sql`
    insert into public.audit_log (actor_id, action, target, details)
    values (${actorId}, ${action}, ${target}, ${sql.json(details)})
  `;
}
