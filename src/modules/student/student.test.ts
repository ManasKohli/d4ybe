import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '../../db/client.js';
import * as repo from './student.repository.js';
import { progressBody } from './student.schemas.js';
import { createStudentService } from './student.service.js';

vi.mock('./student.repository.js');

const completedAt = new Date('2027-01-15T12:00:00.000Z');
const complete = (moduleSlug: string) =>
  createStudentService({} as Sql).completeChapter('student-1', { moduleSlug, chapterSlug: 'chapter' });

describe('completeChapter', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(repo.saveProgress).mockResolvedValue(completedAt);
  });

  it.each([
    ['an enrolled module', 'casper', { enrolled: true, has_seat: false }],
    ['start-here with a seat', 'start-here', { enrolled: false, has_seat: true }],
  ])('saves %s', async (_name, moduleSlug, access) => {
    vi.mocked(repo.findChapterAccess).mockResolvedValue({ chapter_exists: true, ...access });
    await expect(complete(moduleSlug)).resolves.toEqual({
      moduleSlug,
      chapterSlug: 'chapter',
      completedAt: '2027-01-15T12:00:00.000Z',
    });
  });

  it.each([
    ['an unknown module', 'casper', null, 400],
    ['an unknown chapter', 'casper', { chapter_exists: false, enrolled: true, has_seat: true }, 400],
    ['another module with only a seat', 'casper', { chapter_exists: true, enrolled: false, has_seat: true }, 403],
    ['start-here without a seat', 'start-here', { chapter_exists: true, enrolled: false, has_seat: false }, 403],
  ])('refuses %s and writes nothing', async (_name, moduleSlug, access, status) => {
    vi.mocked(repo.findChapterAccess).mockResolvedValue(access);
    await expect(complete(moduleSlug)).rejects.toMatchObject({ status });
    expect(repo.saveProgress).not.toHaveBeenCalled();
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
