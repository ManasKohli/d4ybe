import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '../../db/client.js';
import type { Storage } from '../../lib/storage.js';
import * as repo from './student.repository.js';
import { progressBody, submissionBody } from './student.schemas.js';
import { assignmentStatus, createStudentService, moduleProgress } from './student.service.js';

vi.mock('./student.repository.js');

const completedAt = new Date('2027-01-15T12:00:00.000Z');
const complete = (moduleSlug: string) =>
  createStudentService({} as Sql, {} as Storage).completeChapter('student-1', { moduleSlug, chapterSlug: 'chapter' });

describe('completeChapter', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(repo.chapterExists).mockResolvedValue(true);
    vi.mocked(repo.saveProgress).mockResolvedValue(completedAt);
  });

  it.each([
    ['an enrolled module', 'casper', { cohort_id: null, enrolled: ['casper'] }],
    ['start-here with a seat', 'start-here', { cohort_id: 'cohort', enrolled: [] }],
  ])('saves %s', async (_name, moduleSlug, access) => {
    vi.mocked(repo.findAccess).mockResolvedValue({ track: null, primary_mentor_id: null, ...access });
    await expect(complete(moduleSlug)).resolves.toEqual({
      moduleSlug,
      chapterSlug: 'chapter',
      completedAt: '2027-01-15T12:00:00.000Z',
    });
  });

  it.each([
    ['an unknown module or chapter', 'casper', false, { cohort_id: 'cohort', enrolled: ['casper'] }, 400],
    ['another module with only a seat', 'casper', true, { cohort_id: 'cohort', enrolled: [] }, 403],
    ['start-here without a seat', 'start-here', true, { cohort_id: null, enrolled: ['casper'] }, 403],
  ])('refuses %s and writes nothing', async (_name, moduleSlug, exists, access, status) => {
    vi.mocked(repo.chapterExists).mockResolvedValue(exists);
    vi.mocked(repo.findAccess).mockResolvedValue({ track: null, primary_mentor_id: null, ...access });
    await expect(complete(moduleSlug)).rejects.toMatchObject({ status });
    expect(repo.saveProgress).not.toHaveBeenCalled();
  });
});

describe('assignmentStatus', () => {
  const now = new Date('2027-01-15T12:00:00Z');
  const due = (value: string) => new Date(value);

  it.each([
    ['not-started', null],
    ['not-started', due('2027-01-18T12:00:01Z')],
    ['due-soon', due('2027-01-18T12:00:00Z')],
    ['due-soon', due('2027-01-15T12:00:00Z')],
    ['overdue', due('2027-01-15T11:59:59Z')],
  ])('is %s before anything is submitted, due %s', (status, due_at) => {
    expect(assignmentStatus({ submitted_at: null, review_status: null, due_at, needs_review: true }, now)).toBe(status);
  });

  it.each([
    ['submitted', null],
    ['in-review', 'assigned'],
    ['in-review', 'in_progress'],
    ['feedback-ready', 'completed'],
    ['revise', 'cancelled'],
  ] as const)('is %s once submitted with review %s, even past the due date', (status, review_status) => {
    const row = { submitted_at: now, review_status, due_at: due('2026-01-01T00:00:00Z'), needs_review: true };
    expect(assignmentStatus(row, now)).toBe(status);
  });

  it('is completed once submitted when no review is needed', () => {
    const row = { submitted_at: now, review_status: null, due_at: null, needs_review: false };
    expect(assignmentStatus(row, now)).toBe('completed');
  });
});

describe('moduleProgress', () => {
  it.each([
    ['available', [], false, 0, null],
    ['available', ['a'], false, 1, null],
    ['enrolled', [], true, 0, 'a'],
    ['in-progress', ['b'], true, 1, 'a'],
    ['complete', ['b', 'a'], true, 2, null],
    // A chapter that has since left the program doesn't count.
    ['enrolled', ['gone'], true, 0, 'a'],
  ])('is %s with %j done and open = %s', (status, completed, open, done, nextChapter) => {
    expect(moduleProgress({ slug: 'dat', chapter_slugs: ['a', 'b'], completed }, open)).toEqual({
      slug: 'dat',
      status,
      done,
      total: 2,
      nextChapter,
    });
  });
});

describe('progressBody', () => {
  it.each([
    { moduleSlug: 'casper' },
    { moduleSlug: 'casper', chapterSlug: 'a\u0000b' },
    { moduleSlug: 'casper', chapterSlug: ['the-format'] },
    { moduleSlug: 'a'.repeat(101), chapterSlug: 'the-format' },
    { moduleSlug: 'casper', chapterSlug: 'the-format', studentId: 'someone-else' },
  ])('rejects %j', (body) => {
    expect(progressBody.safeParse(body).success).toBe(false);
  });
});

describe('submissionBody', () => {
  const link = (videoUrl: string) =>
    submissionBody.safeParse({ items: [{ kind: 'video_link', label: 'Video 1', videoUrl }] }).success;

  it.each([
    'https://www.youtube.com/watch?v=abc',
    'https://m.youtube.com/shorts/abc',
    'https://youtu.be/abc',
    'https://vimeo.com/123/hash',
    'https://www.loom.com/share/abc',
    'https://drive.google.com/file/d/abc/view',
    'https://docs.google.com/videos/d/abc',
  ])('accepts %s', (url) => {
    expect(link(url)).toBe(true);
  });

  it.each([
    'http://youtu.be/abc',
    'https://youtube.com',
    'https://notyoutube.com/abc',
    'https://youtube.com.evil.example/abc',
    'https://evil.example/https://youtu.be/abc',
    'https://youtu.be@evil.example/abc',
    'javascript:alert(1)//youtube.com/a',
    'youtube',
  ])('refuses %s', (url) => {
    expect(link(url)).toBe(false);
  });
});
