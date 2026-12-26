import { describe, expect, it } from 'vitest';
import { creditBody, enrollmentBody, inviteBody, mentorPatchBody, studentPatchBody } from './admin.schemas.js';
import { daysOpen } from './admin.service.js';

describe('daysOpen', () => {
  const now = new Date('2027-01-15T12:00:00Z');
  it.each([
    ['2027-01-15T12:00:00Z', 0],
    ['2027-01-14T12:00:01Z', 0],
    ['2027-01-14T12:00:00Z', 1],
    ['2027-01-10T11:00:00Z', 5],
    ['2027-01-16T00:00:00Z', 0], // a clock a little ahead never makes it negative
  ])('counts whole days since %s as %i', (from, days) => {
    expect(daysOpen(new Date(from), now)).toBe(days);
  });
});

describe('admin request bodies', () => {
  const id = '00000000-0000-4000-a000-0000000000c1';

  it('lower-cases an invite email and defaults to a mentor', () => {
    expect(inviteBody.parse({ email: 'Dr.Lee@Example.com' })).toEqual({ email: 'dr.lee@example.com', role: 'mentor' });
    expect(inviteBody.safeParse({ email: 'lee@example.com', role: 'student' }).success).toBe(false);
  });

  it('drops repeated modules', () => {
    expect(enrollmentBody.parse({ studentId: id, moduleSlugs: ['dat', 'dat', 'casper'], source: 'admin' }).moduleSlugs).toEqual(['dat', 'casper']);
  });

  it.each([
    [creditBody, { studentId: id, kind: 'review', delta: 0, reason: 'x' }],
    [creditBody, { studentId: id, kind: 'review', delta: 1.5, reason: 'x' }],
    [creditBody, { studentId: id, kind: 'review', delta: 1, reason: ' ' }],
    [studentPatchBody, {}],
    [mentorPatchBody, {}],
    [mentorPatchBody, { schedulingUrl: 'javascript:alert(1)' }],
    [mentorPatchBody, { role: 'admin' }],
  ] as const)('refuses %#', (schema, body) => {
    expect(schema.safeParse(body).success).toBe(false);
  });
});
