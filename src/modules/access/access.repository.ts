import type { Db } from '../../db/client.js';

export async function lockStudent(sql: Db, studentId: string): Promise<void> {
  // Without a limit, a few requests stuck behind one lock would use up the whole pool.
  await sql`set local lock_timeout = '3s'`;
  await sql`select 1 from public.student_profiles where user_id = ${studentId} for update`;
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
