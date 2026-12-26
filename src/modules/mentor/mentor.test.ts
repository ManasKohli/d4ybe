import { describe, expect, it } from 'vitest';
import { reviewStatus } from './mentor.service.js';

describe('reviewStatus', () => {
  const now = new Date('2027-01-15T12:00:00Z');
  it.each([
    ['new', 'assigned', '2027-01-18T12:00:01Z'],
    ['due-soon', 'assigned', '2027-01-18T12:00:00Z'],
    ['in-review', 'in_progress', '2027-01-16T12:00:00Z'],
    ['overdue', 'assigned', '2027-01-15T11:59:59Z'],
    ['overdue', 'in_progress', '2027-01-15T11:59:59Z'],
    ['completed', 'completed', '2027-01-01T00:00:00Z'],
  ] as const)('is %s when %s and due %s', (expected, status, due) => {
    expect(reviewStatus({ status, due_at: new Date(due) }, now)).toBe(expected);
  });
});
