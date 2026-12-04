import type { TransactionSql } from '../../db/client.js';
import { AppError } from '../../errors/app-error.js';
import * as repo from './access.repository.js';

// The only writer of enrollments and credit_ledger (D12). Other modules call it inside their own
// transaction. Module grants arrive with the admin and payments steps, which are what use them.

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
