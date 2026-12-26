import type { Db } from '../../db/client.js';

export type CreditKind = 'review' | 'one_on_one';
export type GrantSource = 'hardship' | 'admin';

/** Without a limit, a few requests stuck behind one lock would use up the whole pool. */
async function lockTimeout(sql: Db): Promise<void> {
  await sql`set local lock_timeout = '3s'`;
}

export async function lockStudent(sql: Db, studentId: string): Promise<void> {
  await lockTimeout(sql);
  await sql`select 1 from public.student_profiles where user_id = ${studentId} for update`;
}

export interface CohortSeats {
  capacity: number;
  /** Members, plus non-members holding an unexpired checkout (D7, D14). */
  held: number;
}

/**
 * Locks the cohort row, the same lock checkout takes, then counts its seats. Two statements on
 * purpose: under READ COMMITTED a statement that waited for the lock would still count with the
 * snapshot it started with, missing the seat the other transaction just took. Null for no such cohort.
 */
export async function lockCohort(sql: Db, cohortId: string): Promise<CohortSeats | null> {
  await lockTimeout(sql);
  const locked = await sql`select 1 from public.cohorts where id = ${cohortId} for update`;
  if (locked.length === 0) return null;
  const [row] = await sql<[CohortSeats]>`
    select c.capacity,
           (select count(*) from public.student_profiles s where s.cohort_id = c.id)::int
           + (select count(distinct o.user_id) from public.orders o
              where o.cohort_id = c.id and o.status = 'pending' and o.expires_at > now()
                and not exists (
                  select 1 from public.student_profiles s where s.user_id = o.user_id and s.cohort_id = c.id
                ))::int as held
    from public.cohorts c
    where c.id = ${cohortId}
  `;
  return row;
}

/** False when the student has no student profile. */
export async function setCohort(sql: Db, studentId: string, cohortId: string | null): Promise<boolean> {
  const rows = await sql`
    update public.student_profiles set cohort_id = ${cohortId} where user_id = ${studentId} returning user_id
  `;
  return rows.length > 0;
}

/** Returns the modules that were new; ones the student already had are left as they were. */
export async function insertEnrollments(
  sql: Db,
  studentId: string,
  moduleSlugs: string[],
  source: GrantSource,
  grantedBy: string,
): Promise<string[]> {
  const rows = await sql<{ module_slug: string }[]>`
    insert into public.enrollments (student_id, module_slug, source, granted_by)
    select ${studentId}, slug, ${source}, ${grantedBy} from unnest(${moduleSlugs}::text[]) as slug
    on conflict (student_id, module_slug) do nothing
    returning module_slug
  `;
  return rows.map((row) => row.module_slug);
}

export async function balance(sql: Db, studentId: string, kind: CreditKind): Promise<number> {
  const [row] = await sql<[{ n: number }]>`
    select coalesce(sum(delta), 0)::int as n from public.credit_ledger where student_id = ${studentId} and kind = ${kind}
  `;
  return row.n;
}

export interface NewCredit {
  kind: CreditKind;
  delta: number;
  reason: string;
  reviewId: string | null;
  grantedBy: string | null;
}

export async function insertCredit(sql: Db, studentId: string, credit: NewCredit): Promise<void> {
  await sql`
    insert into public.credit_ledger (student_id, kind, delta, reason, review_id, granted_by)
    values (${studentId}, ${credit.kind}, ${credit.delta}, ${credit.reason}, ${credit.reviewId}, ${credit.grantedBy})
  `;
}

/** False, and nothing written, when there are no rounds left. */
export async function spendReviewCredit(sql: Db, studentId: string, reviewId: string): Promise<boolean> {
  const rows = await sql`
    insert into public.credit_ledger (student_id, kind, delta, reason, review_id)
    select ${studentId}, 'review', -1, 'Submitted for review', ${reviewId}
    where (
      select coalesce(sum(delta), 0) from public.credit_ledger
      where student_id = ${studentId} and kind = 'review'
    ) > 0
    returning id
  `;
  return rows.length > 0;
}
