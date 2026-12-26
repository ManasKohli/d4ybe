import type { TransactionSql } from '../../db/client.js';
import { AppError } from '../../errors/app-error.js';
import * as repo from './access.repository.js';

export type { CreditKind, GrantSource } from './access.repository.js';

// The only writer of enrollments, credit_ledger and seats (student_profiles.cohort_id; D12, D14).
// Other modules call it inside their own transaction. Lock order, to rule out deadlocks:
// the cohort first, then the student.

/** Holds the student's row until the transaction ends. Take it before reading anything you'll act on (D16). */
export function lockStudent(tx: TransactionSql, studentId: string): Promise<void> {
  return repo.lockStudent(tx, studentId);
}

/** Spends one review round. The caller holds lockStudent. */
export async function useReviewCredit(tx: TransactionSql, studentId: string, reviewId: string): Promise<void> {
  if (!(await repo.spendReviewCredit(tx, studentId, reviewId))) {
    throw new AppError(409, 'no_rounds_left', 'You have no review rounds left');
  }
}

/** Gives the round back when an admin cancels a review. The caller holds lockStudent. */
export function returnReviewCredit(tx: TransactionSql, studentId: string, reviewId: string, adminId: string): Promise<void> {
  return repo.insertCredit(tx, studentId, {
    kind: 'review',
    delta: 1,
    reason: 'Review cancelled by an admin',
    reviewId,
    grantedBy: adminId,
  });
}

/**
 * Puts the student in a cohort, or takes their seat away with null. A new seat takes the cohort
 * lock checkout takes and is refused when the cohort is full (D14); an admin who means to go
 * over raises the capacity first. The student keeps their modules either way.
 */
export async function setSeat(
  tx: TransactionSql,
  studentId: string,
  cohortId: string | null,
  current: string | null,
): Promise<void> {
  if (cohortId === current) return;
  if (cohortId) {
    const seats = await repo.lockCohort(tx, cohortId);
    if (!seats) throw AppError.badRequest('That cohort doesn’t exist');
    if (seats.held >= seats.capacity) {
      throw new AppError(409, 'cohort_full', `This cohort is full (${seats.capacity} seats). Raise its capacity first.`);
    }
  }
  if (!(await repo.setCohort(tx, studentId, cohortId))) throw AppError.notFound('Student not found');
}

/** Opens modules for the student (D3, D22). Returns the ones that are new to them. */
export function grantModules(
  tx: TransactionSql,
  studentId: string,
  moduleSlugs: string[],
  source: repo.GrantSource,
  adminId: string,
): Promise<string[]> {
  return repo.insertEnrollments(tx, studentId, moduleSlugs, source, adminId);
}

/**
 * Adds credits, or takes them away with a negative delta (a one-on-one that happened, D2).
 * The caller holds lockStudent. Returns the new balance.
 */
export async function adjustCredits(
  tx: TransactionSql,
  studentId: string,
  credit: { kind: repo.CreditKind; delta: number; reason: string },
  adminId: string,
): Promise<number> {
  const before = await repo.balance(tx, studentId, credit.kind);
  if (before + credit.delta < 0) {
    throw new AppError(409, 'not_enough_credits', `The student has only ${before} left`);
  }
  await repo.insertCredit(tx, studentId, { ...credit, reviewId: null, grantedBy: adminId });
  return before + credit.delta;
}
