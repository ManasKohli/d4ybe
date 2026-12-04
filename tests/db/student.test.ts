import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authAdmin, createAuthUser, hasDb, inRollback, SEED, signIn, TEST_SUPABASE_URL, testDb } from '../helpers/db.js';
import type { Sql } from '../../src/db/client.js';
import { createMeService } from '../../src/modules/me/me.service.js';
import { buildTestApp } from '../helpers/test-app.js';

// End to end with real Supabase sessions. Writes go to throwaway accounts, never the seed users.
describe.skipIf(!hasDb)('onboarding and progress', () => {
  const sql = testDb();
  const app = buildTestApp({ env: { SUPABASE_URL: TEST_SUPABASE_URL }, sql });
  const emails = [`step2a.${randomUUID()}@d4y.local`, `step2a.${randomUUID()}@d4y.local`] as const;
  let token: string;
  let id: string;
  let otherId: string;

  const createStudent = async (email: string): Promise<string> => {
    const res = await authAdmin('users', { email, password: SEED.password, email_confirm: true });
    expect(res.status).toBe(200);
    return ((await res.json()) as { id: string }).id;
  };
  const post = (path: string, body: object, bearer = token) =>
    request(app).post(path).set('Authorization', `Bearer ${bearer}`).send(body);
  const progress = () =>
    sql`select student_id, module_slug, chapter_slug from public.chapter_progress where student_id in (${id}, ${otherId})`;

  beforeAll(async () => {
    id = await createStudent(emails[0]);
    otherId = await createStudent(emails[1]);
    token = await signIn(emails[0]);
  });

  const giveSeat = () =>
    sql`update public.student_profiles set cohort_id = ${SEED.cohortId}, primary_mentor_id = ${SEED.mentor.id} where user_id = ${id}`;

  // Every test starts from a fresh sign-up, so they pass in any order.
  beforeEach(async () => {
    await sql`delete from public.chapter_progress where student_id = ${id}`;
    await sql`delete from public.enrollments where student_id = ${id}`;
    await sql`delete from public.student_profiles where user_id = ${id}`;
    await sql`insert into public.student_profiles (user_id) values (${id})`;
  });

  afterAll(async () => {
    await sql`delete from auth.users where email in ${sql([...emails])}`;
    await sql.end();
  });

  it('refuses both routes without a token, and to staff', async () => {
    const bodies = {
      '/me/onboarding': { track: 'US', cycle: '2027' },
      '/student/progress': { moduleSlug: 'start-here', chapterSlug: 'welcome' },
    };
    const staff = await Promise.all([signIn(SEED.mentor.email), signIn(SEED.admin.email)]);
    for (const [path, body] of Object.entries(bodies)) {
      expect((await request(app).post(path).send(body)).status).toBe(401);
      for (const bearer of staff) expect((await post(path, body, bearer)).status).toBe(403);
    }
  });

  it('saves track and cycle for the caller only, and lets them change it', async () => {
    const first = await post('/me/onboarding', { track: 'US', cycle: '2027' });
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body).toMatchObject({ id, student: { track: 'US', cycle: '2027', hasSeat: false } });

    const second = await post('/me/onboarding', { track: 'Canada', cycle: '2027-2028' });
    expect(second.body.student).toMatchObject({ track: 'Canada', cycle: '2027-2028' });

    const [other] = await sql`select track, cycle from public.student_profiles where user_id = ${otherId}`;
    expect(other).toEqual({ track: null, cycle: null });
  });

  it('keeps the seat and mentor out of reach', async () => {
    const res = await post('/me/onboarding', { track: 'US', cycle: '2027', cohort_id: SEED.cohortId });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');

    // An existing seat and mentor survive a later onboarding call.
    await giveSeat();
    const again = await post('/me/onboarding', { track: 'US', cycle: '2027' });
    expect(again.body.student).toMatchObject({ cohortId: SEED.cohortId, primaryMentorId: SEED.mentor.id });
  });

  it('recreates a missing student row', async () => {
    await sql`delete from public.student_profiles where user_id = ${id}`;
    const res = await post('/me/onboarding', { track: 'US', cycle: '2027' });
    expect(res.status).toBe(200);
    expect(res.body.student).toMatchObject({ track: 'US', cycle: '2027' });
  });

  it('refuses a caller whose role changed after the role check', async () => {
    await inRollback(sql, async (tx) => {
      const changed = await createAuthUser(tx);
      await tx`update public.profiles set role = 'mentor' where id = ${changed}`;
      await tx`delete from public.student_profiles where user_id = ${changed}`;
      const me = createMeService(tx as unknown as Sql);
      await expect(
        me.completeOnboarding({ id: changed, role: 'student' }, { track: 'US', cycle: '2027' }),
      ).rejects.toMatchObject({ status: 403 });
      expect(await tx`select 1 from public.student_profiles where user_id = ${changed}`).toHaveLength(0);
    });
  });

  it('needs a seat for start-here', async () => {
    const body = { moduleSlug: 'start-here', chapterSlug: 'welcome' };
    expect((await post('/student/progress', body)).status).toBe(403);
    await giveSeat();
    expect((await post('/student/progress', body)).status).toBe(200);
  });

  it('records a chapter once, keeping the first completion time', async () => {
    const body = { moduleSlug: 'start-here', chapterSlug: 'welcome' };
    await giveSeat();
    const results = await Promise.all([post('/student/progress', body), post('/student/progress', body)]);
    const repeat = await post('/student/progress', body);
    for (const res of [...results, repeat]) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ...body, completedAt: repeat.body.completedAt });
    }
    expect(await progress()).toEqual([{ student_id: id, module_slug: 'start-here', chapter_slug: 'welcome' }]);
  });

  it('needs an enrollment for every other module', async () => {
    const body = { moduleSlug: 'casper', chapterSlug: 'the-format' };
    expect((await post('/student/progress', body)).status).toBe(403);
    await sql`insert into public.enrollments (student_id, module_slug, source, granted_by) values (${id}, 'casper', 'admin', ${SEED.admin.id})`;
    expect((await post('/student/progress', body)).status).toBe(200);
  });

  it('rejects unknown slugs, another module’s chapter, and a student id in the body', async () => {
    await giveSeat();
    const before = await progress();
    for (const body of [
      { moduleSlug: 'nope', chapterSlug: 'welcome' },
      { moduleSlug: 'start-here', chapterSlug: 'nope' },
      { moduleSlug: 'start-here', chapterSlug: 'the-format' },
      { moduleSlug: 'start-here', chapterSlug: 'timeline-quiz', studentId: otherId },
    ]) {
      expect((await post('/student/progress', body)).status).toBe(400);
    }
    expect(await progress()).toEqual(before);
  });
});
