import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import type { Sql, TransactionSql } from '../../src/db/client.js';
import type { Storage } from '../../src/lib/storage.js';
import { createStudentService } from '../../src/modules/student/student.service.js';
import { createAuthUser, hasDb, inRollback, SEED, signIn, TEST_SUPABASE_URL, testDb } from '../helpers/db.js';
import { buildTestApp } from '../helpers/test-app.js';

const service = (tx: TransactionSql) => createStudentService(tx as unknown as Sql, {} as Storage);

async function createCohort(tx: TransactionSql): Promise<string> {
  const [row] = await tx<[{ id: string }]>`insert into public.cohorts (name) values (${randomUUID()}) returning id`;
  return row.id;
}

/** A student with a seat, the seed mentor, and these modules. */
async function createStudent(tx: TransactionSql, cohortId: string | null, modules: string[] = []): Promise<string> {
  const id = await createAuthUser(tx);
  await tx`update public.student_profiles set track = 'Canada', cohort_id = ${cohortId}, primary_mentor_id = ${SEED.mentor.id} where user_id = ${id}`;
  for (const slug of modules) {
    await tx`insert into public.enrollments (student_id, module_slug, source) values (${id}, ${slug}, 'admin')`;
  }
  return id;
}

async function createAssignment(tx: TransactionSql, cohortId: string, module: string, title = module): Promise<string> {
  const [row] = await tx<[{ id: string }]>`
    insert into public.assignments (cohort_id, module_slug, title) values (${cohortId}, ${module}, ${title}) returning id`;
  return row.id;
}

async function submit(tx: TransactionSql, assignmentId: string, studentId: string, version = 1): Promise<string> {
  const [row] = await tx<[{ id: string }]>`
    insert into public.submissions (assignment_id, student_id, version) values (${assignmentId}, ${studentId}, ${version}) returning id`;
  return row.id;
}

async function review(tx: TransactionSql, submissionId: string, status: string): Promise<string> {
  const [row] = await tx<[{ id: string }]>`
    insert into public.reviews (submission_id, mentor_id, status, due_at, completed_at, strengths, feedback_file_path, feedback_file_name)
    values (${submissionId}, ${SEED.mentor.id}, ${status}, now(), ${status === 'completed' ? new Date() : null},
            'Well argued', 'secret/path.pdf', 'comments.pdf')
    returning id`;
  return row.id;
}

describe.skipIf(!hasDb)('student pages', () => {
  const sql = testDb();
  afterAll(() => sql.end());

  describe('assignments', () => {
    it('lists only the cohort’s assignments in modules the student can open, earliest due first', async () => {
      await inRollback(sql, async (tx) => {
        const [cohort, otherCohort] = [await createCohort(tx), await createCohort(tx)];
        const id = await createStudent(tx, cohort, ['casper']);
        await createAssignment(tx, cohort, 'casper', 'undated');
        for (const [title, dueAt] of [['later', '2099-02-01Z'], ['sooner', '2099-01-01Z']] as const) {
          const assignment = await createAssignment(tx, cohort, 'start-here', title);
          await tx`update public.assignments set due_at = ${dueAt} where id = ${assignment}`;
        }
        await createAssignment(tx, cohort, 'dat');
        await createAssignment(tx, otherCohort, 'casper', 'other cohort');
        const { assignments } = await service(tx).getAssignments(id);
        expect(assignments.map((a) => a.title)).toEqual(['sooner', 'later', 'undated']);
      });
    });

    it('shows the student’s own latest version and its live review', async () => {
      await inRollback(sql, async (tx) => {
        const cohort = await createCohort(tx);
        const [id, other] = [await createStudent(tx, cohort, ['casper']), await createStudent(tx, cohort, ['casper'])];
        const assignment = await createAssignment(tx, cohort, 'casper');
        const read = async () => (await service(tx).getAssignments(id)).assignments[0];

        await review(tx, await submit(tx, assignment, other), 'completed');
        expect(await read()).toMatchObject({ status: 'not-started', canSubmit: true, submittedAt: null, feedbackId: null });

        const first = await submit(tx, assignment, id);
        await review(tx, first, 'reassigned');
        expect(await read()).toMatchObject({ status: 'submitted', canSubmit: false });
        await review(tx, first, 'cancelled');
        expect(await read()).toMatchObject({ status: 'revise', canSubmit: true });
        const feedbackId = await review(tx, first, 'completed');
        expect(await read()).toMatchObject({ status: 'feedback-ready', canSubmit: true, feedbackId });

        await review(tx, await submit(tx, assignment, id, 2), 'in_progress');
        expect(await read()).toMatchObject({ status: 'in-review', canSubmit: false, reviewedAt: null, feedbackId: null });
      });
    });

    it('is completed after one submission when no review is needed', async () => {
      await inRollback(sql, async (tx) => {
        const cohort = await createCohort(tx);
        const id = await createStudent(tx, cohort, ['casper']);
        const assignment = await createAssignment(tx, cohort, 'casper');
        await tx`update public.assignments set needs_review = false where id = ${assignment}`;
        await submit(tx, assignment, id);
        const { assignments } = await service(tx).getAssignments(id);
        expect(assignments[0]).toMatchObject({ status: 'completed', canSubmit: false });
      });
    });
  });

  describe('feedback', () => {
    it('returns completed reviews to their student only, without the storage path', async () => {
      await inRollback(sql, async (tx) => {
        const cohort = await createCohort(tx);
        const [id, other] = [await createStudent(tx, cohort, ['casper']), await createStudent(tx, cohort, ['casper'])];
        const assignment = await createAssignment(tx, cohort, 'casper');
        const done = await review(tx, await submit(tx, assignment, id), 'completed');
        const draft = await review(tx, await submit(tx, assignment, id, 2), 'in_progress');

        expect((await service(tx).getFeedbackList(id)).feedback.map((f) => f.id)).toEqual([done]);
        const feedback = await service(tx).getFeedback(id, done);
        expect(feedback).toMatchObject({ assignmentId: assignment, strengths: 'Well argued', feedbackFileName: 'comments.pdf' });
        expect(JSON.stringify(feedback)).not.toContain('secret/path');

        await expect(service(tx).getFeedback(id, draft)).rejects.toMatchObject({ status: 404 });
        await expect(service(tx).getFeedback(other, done)).rejects.toMatchObject({ status: 404 });
        expect(await service(tx).getFeedbackList(other)).toEqual({ feedback: [] });

        const newer = await review(tx, await submit(tx, assignment, id, 3), 'completed');
        await tx`update public.reviews set completed_at = now() + interval '1 hour' where id = ${newer}`;
        expect((await service(tx).getFeedbackList(id)).feedback.map((f) => f.id)).toEqual([newer, done]);
      });
    });
  });

  describe('sessions', () => {
    it('lists upcoming events for the student’s modules and track, and none without a seat', async () => {
      await inRollback(sql, async (tx) => {
        await tx`delete from public.events`;
        const add = (title: string, module: string | null, track: string | null, startsIn: string) =>
          tx`insert into public.events (title, kind, module_slug, track, starts_at, duration_min, join_url)
             values (${title}, 'live', ${module}, ${track}, now() + ${startsIn}::interval, 60, 'https://example.com/join')`;
        await add('later', null, 'Canada', '2 days');
        await add('under way', 'casper', null, '-30 minutes');
        await add('finished', null, null, '-61 minutes');
        await add('other track', null, 'US', '1 day');
        await add('other module', 'dat', null, '1 day');

        const seated = await createStudent(tx, await createCohort(tx), ['casper']);
        const { events } = await service(tx).getSessions(seated);
        expect(events.map((e) => e.title)).toEqual(['under way', 'later']);

        await tx`update public.student_profiles set track = null where user_id = ${seated}`;
        expect((await service(tx).getSessions(seated)).events.map((e) => e.title)).toEqual(['under way', 'other track', 'later']);

        const noSeat = await createStudent(tx, null, ['casper']);
        expect((await service(tx).getSessions(noSeat)).events).toEqual([]);
        expect((await service(tx).getHome(noSeat)).events).toEqual([]);
      });
    });

    it('shares the mentor’s booking link only while they are active', async () => {
      await inRollback(sql, async (tx) => {
        const id = await createStudent(tx, await createCohort(tx));
        expect((await service(tx).getSessions(id)).mentor?.schedulingUrl).toMatch(/^https:/);
        await tx`update public.mentor_profiles set status = 'paused' where user_id = ${SEED.mentor.id}`;
        expect((await service(tx).getSessions(id)).mentor).toMatchObject({ name: 'Morgan Mentor', schedulingUrl: null });
        await tx`update public.student_profiles set primary_mentor_id = null where user_id = ${id}`;
        expect((await service(tx).getSessions(id)).mentor).toBeNull();
      });
    });
  });

  it('home shows every module in order, with the student’s own progress', async () => {
    await inRollback(sql, async (tx) => {
      const cohort = await createCohort(tx);
      const id = await createStudent(tx, cohort, ['casper']);
      await createAssignment(tx, cohort, 'casper');
      await service(tx).completeChapter(id, { moduleSlug: 'start-here', chapterSlug: 'welcome' });
      const home = await service(tx).getHome(id);
      expect(home.modules).toHaveLength(8);
      expect(home.modules[0]).toEqual({ slug: 'start-here', status: 'in-progress', done: 1, total: 6, nextChapter: 'choose-your-track' });
      expect(home.modules.filter((m) => m.status !== 'available').map((m) => m.slug)).toEqual(['start-here', 'casper']);
      expect(home.assignments).toHaveLength(1);

      const other = await createStudent(tx, cohort);
      expect((await service(tx).getHome(other)).modules[0]).toMatchObject({ status: 'enrolled', done: 0 });
    });
  });

  it('works for a brand-new sign-up', async () => {
    await inRollback(sql, async (tx) => {
      const id = await createAuthUser(tx);
      const home = await service(tx).getHome(id);
      expect(home.modules.every((m) => m.status === 'available' && m.nextChapter === null)).toBe(true);
      expect(home).toMatchObject({ assignments: [], events: [] });
      expect(await service(tx).getSessions(id)).toEqual({ events: [], mentor: null });
    });
  });

  it('schools survive a malformed hand-typed row', async () => {
    await inRollback(sql, async (tx) => {
      await tx`insert into public.schools (name, place, degree, country, latitude, longitude, facts, verified_at) values
        ('AA good', 'x', 'DDS', 'Canada', 43.66, -79.39, '[["DAT","Required"],["GPA",3.5]]', '2026-10-05'),
        ('AA bad', 'x', 'DDS', 'Canada', null, null, '[["Deadline", null]]', null)`;
      const { schools } = await service(tx).getSchools();
      expect(schools.find((s) => s.name === 'AA good')).toMatchObject({
        coordinates: { lat: 43.66, lon: -79.39 },
        facts: [['DAT', 'Required'], ['GPA', '3.5']],
        verifiedAt: '2026-10-05',
      });
      expect(schools.find((s) => s.name === 'AA bad')).toMatchObject({ coordinates: null, facts: [], verifiedAt: null });
    });
  });

  it('serves every page over HTTP to students only', async () => {
    const app = buildTestApp({ env: { SUPABASE_URL: TEST_SUPABASE_URL }, sql });
    const [student, mentor] = [await signIn(SEED.student.email), await signIn(SEED.mentor.email)];
    const get = (path: string, token: string) => request(app).get(`/student/${path}`).set('Authorization', `Bearer ${token}`);
    for (const path of ['home', 'assignments', 'sessions', 'feedback', 'schools']) {
      const res = await get(path, student);
      expect(res.status, path).toBe(200);
      expect(res.headers['cache-control']).toBe(path === 'schools' ? 'private, max-age=3600' : 'no-store');
      expect((await get(path, mentor)).status, path).toBe(403);
      expect((await request(app).get(`/student/${path}`)).status, path).toBe(401);
    }
    expect((await get('feedback/not-a-uuid', student)).status).toBe(400);
    expect((await get(`feedback/${randomUUID()}`, student)).status).toBe(404);
  });
});
