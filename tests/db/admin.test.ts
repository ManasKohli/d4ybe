import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authAdmin, hasDb, SEED, signIn, TEST_SUPABASE_URL, testDb } from '../helpers/db.js';
import { buildTestApp } from '../helpers/test-app.js';

// The admin API end to end, with real sessions and real Supabase Auth for invites. Everyone here
// is a throwaway account, so nothing touches the seed data the other suites rely on.
describe.skipIf(!hasDb)('admin', () => {
  const sql = testDb();
  const key = process.env.TEST_SUPABASE_SECRET_KEY ?? 'unused-without-a-database';
  const app = buildTestApp({ env: { SUPABASE_URL: TEST_SUPABASE_URL, SUPABASE_SECRET_KEY: key }, sql });

  interface Person {
    id: string;
    email: string;
    token: string;
  }
  let admin: Person;
  let student: Person;
  let other: Person;
  let mentor: Person;
  let newMentor: Person;
  let cohort: string;
  let smallCohort: string;
  let assignment: string;
  const created: string[] = [];

  const createPerson = async (name = 'Test Person'): Promise<Person> => {
    const email = `step5.${randomUUID()}@d4y.local`;
    const res = await authAdmin('users', { email, password: SEED.password, email_confirm: true, user_metadata: { full_name: name } });
    const { id } = (await res.json()) as { id: string };
    created.push(id);
    return { id, email, token: await signIn(email) };
  };
  const promote = async (person: Person, role: 'mentor' | 'admin') => {
    await sql`delete from public.student_profiles where user_id = ${person.id}`;
    await sql`update public.profiles set role = ${role} where id = ${person.id}`;
    if (role === 'mentor') {
      await sql`insert into public.mentor_profiles (user_id, status, orientation_done_at, confidentiality_signed_at) values (${person.id}, 'active', now(), now())`;
    }
  };
  const call = (who: Person, method: 'get' | 'post' | 'patch', path: string, body?: object) =>
    request(app)[method](path).set('Authorization', `Bearer ${who.token}`).send(body);
  const credits = async (id: string, kind = 'review') => {
    const [row] = await sql<[{ n: number }]>`select coalesce(sum(delta), 0)::int as n from public.credit_ledger where student_id = ${id} and kind = ${kind}`;
    return row.n;
  };
  const audits = (action: string, target: string) =>
    sql`select actor_id, details from public.audit_log where action = ${action} and target = ${target} order by id`;

  /** A submission with a live review for `mentor`, the round spent as the student flow spends it. */
  const openReview = async (): Promise<string> => {
    const [version] = await sql<[{ n: number }]>`select coalesce(max(version), 0)::int + 1 as n from public.submissions where assignment_id = ${assignment} and student_id = ${student.id}`;
    const [submission] = await sql<[{ id: string }]>`
      insert into public.submissions (assignment_id, student_id, version) values (${assignment}, ${student.id}, ${version.n}) returning id`;
    const [review] = await sql<[{ id: string }]>`
      insert into public.reviews (submission_id, mentor_id, due_at) values (${submission.id}, ${mentor.id}, now() + interval '7 days') returning id`;
    await sql`insert into public.credit_ledger (student_id, kind, delta, reason, review_id) values (${student.id}, 'review', 1, 'test', ${review.id}), (${student.id}, 'review', -1, 'test', ${review.id})`;
    return review.id;
  };

  beforeAll(async () => {
    [admin, student, other, mentor, newMentor] = await Promise.all([
      createPerson('Ada Admin'),
      createPerson('Sam Student'),
      createPerson('Olu Other'),
      createPerson('Mo Mentor'),
      createPerson('Nia New'),
    ]);
    await promote(admin, 'admin');
    await promote(mentor, 'mentor');
    await promote(newMentor, 'mentor');
    const [row] = await sql<[{ id: string }]>`insert into public.cohorts (name) values (${`step5 ${randomUUID()}`}) returning id`;
    cohort = row.id;
    const [small] = await sql<[{ id: string }]>`insert into public.cohorts (name, capacity) values (${`step5 small ${randomUUID()}`}, 1) returning id`;
    smallCohort = small.id;
    const [a] = await sql<[{ id: string }]>`
      insert into public.assignments (cohort_id, module_slug, title, answer_spec) values (${cohort}, 'casper', 'Practice set', '{text}') returning id`;
    assignment = a.id;
  });

  // Each test starts with both students seat-less, mentor-less, module-less and with no work.
  beforeEach(async () => {
    await sql`delete from public.submissions where student_id in (${student.id}, ${other.id})`;
    await sql`delete from public.enrollments where student_id in (${student.id}, ${other.id})`;
    await sql`update public.student_profiles set cohort_id = null, primary_mentor_id = null where user_id in (${student.id}, ${other.id})`;
    for (const { id } of [student, other]) {
      for (const kind of ['review', 'one_on_one']) {
        const left = await credits(id, kind);
        if (left) await sql`insert into public.credit_ledger (student_id, kind, delta, reason) values (${id}, ${kind}, ${-left}, 'reset')`;
      }
    }
  });

  afterAll(async () => {
    await sql`delete from public.submissions where student_id in (${student.id}, ${other.id})`;
    await sql`delete from public.volunteer_hours where mentor_id in (${mentor.id}, ${newMentor.id})`;
    await sql`delete from auth.users where id = any (${created})`;
    await sql`delete from public.assignments where id = ${assignment}`;
    await sql`delete from public.cohorts where id in (${cohort}, ${smallCohort})`;
    await sql.end();
  });

  it('is for admins only', async () => {
    for (const who of [student, mentor]) {
      expect((await call(who, 'get', '/admin/overview')).status).toBe(403);
      expect((await call(who, 'post', '/admin/credits', { studentId: student.id, kind: 'review', delta: 5, reason: 'x' })).status).toBe(403);
    }
    expect(await credits(student.id)).toBe(0);
  });

  it('gives the overview, students and mentors', async () => {
    const overview = await call(admin, 'get', '/admin/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.cohorts).toContainEqual(expect.objectContaining({ id: smallCohort, capacity: 1, seatsHeld: 0 }));

    const students = await call(admin, 'get', '/admin/students');
    const row = (students.body.students as { id: string }[]).find((s) => s.id === student.id);
    expect(row).toMatchObject({ name: 'Sam Student', cohort: null, mentor: null, modules: { enrolled: [], completed: 0 } });
    // Staff never show up as students.
    expect((students.body.students as { id: string }[]).some((s) => s.id === mentor.id)).toBe(false);

    const mentors = await call(admin, 'get', '/admin/mentors');
    expect(mentors.body.mentors).toContainEqual(expect.objectContaining({ id: mentor.id, status: 'active', openReviews: 0 }));
  });

  it('assigns a mentor and a seat, and records who did it', async () => {
    const res = await call(admin, 'patch', `/admin/students/${student.id}`, { primaryMentorId: mentor.id, cohortId: cohort });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mentor: { id: mentor.id, name: 'Mo Mentor' }, cohort: { id: cohort } });
    const [entry] = await audits('student.update', `student:${student.id}`).then((rows) => rows.slice(-1));
    expect(entry).toMatchObject({ actor_id: admin.id, details: { cohortId: cohort, primaryMentorId: mentor.id } });

    expect((await call(admin, 'patch', `/admin/students/${student.id}`, { primaryMentorId: other.id })).status).toBe(400);
    expect((await call(admin, 'patch', `/admin/students/${randomUUID()}`, { cohortId: cohort })).status).toBe(404);
    expect((await call(admin, 'patch', `/admin/students/${student.id}`, {})).status).toBe(400);
  });

  it('gives the last seat in a cohort to one student only', async () => {
    const grant = (who: Person) =>
      call(admin, 'post', '/admin/enrollments', { studentId: who.id, moduleSlugs: ['casper'], source: 'hardship', cohortId: smallCohort });
    const results = await Promise.all([grant(student), grant(other)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)?.body.error.code).toBe('cohort_full');
    const [held] = await sql<[{ n: number }]>`select count(*)::int as n from public.student_profiles where cohort_id = ${smallCohort}`;
    expect(held.n).toBe(1);
    // The refused grant opened no modules either.
    const [enrolled] = await sql<[{ n: number }]>`select count(*)::int as n from public.enrollments where student_id in (${student.id}, ${other.id})`;
    expect(enrolled.n).toBe(1);
  });

  it('grants modules: a seat first, repeats are harmless, and the source is kept', async () => {
    const grant = (body: object) => call(admin, 'post', '/admin/enrollments', { studentId: student.id, source: 'hardship', ...body });
    expect((await grant({ moduleSlugs: ['casper'] })).status).toBe(400); // no seat, no cohort
    const first = await grant({ moduleSlugs: ['casper', 'dat', 'casper'], cohortId: cohort });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ cohort: { id: cohort }, modules: { enrolled: ['dat', 'casper'] } });
    const again = await grant({ moduleSlugs: ['dat', 'interview'] });
    expect(again.body.modules.enrolled).toEqual(['dat', 'casper', 'interview']);
    expect((await grant({ moduleSlugs: ['dat'], cohortId: smallCohort })).status).toBe(409); // has a seat elsewhere
    expect((await grant({ moduleSlugs: ['no-such-module'] })).status).toBe(400);

    const rows = await sql`select module_slug, source, granted_by from public.enrollments where student_id = ${student.id} order by module_slug`;
    expect(rows.every((row) => row.source === 'hardship' && row.granted_by === admin.id)).toBe(true);
    const entries = await audits('enrollment.grant', `student:${student.id}`);
    expect(entries.at(-1)?.details).toMatchObject({ modules: ['interview'], newSeat: false });
  });

  it('adds and takes away credits, never below zero', async () => {
    const change = (kind: string, delta: number) =>
      call(admin, 'post', '/admin/credits', { studentId: student.id, kind, delta, reason: 'Pilot package' });
    expect((await change('review', 3)).body.credits).toEqual({ review: 3, oneOnOne: 0 });
    expect((await change('one_on_one', 1)).body.credits).toEqual({ review: 3, oneOnOne: 1 });
    // Two admins recording the same one-on-one: only one can spend the last credit.
    const debits = await Promise.all([change('one_on_one', -1), change('one_on_one', -1)]);
    expect(debits.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await credits(student.id, 'one_on_one')).toBe(0);
    expect((await change('review', 0)).status).toBe(400);
    const [row] = await sql`select granted_by, reason from public.credit_ledger where student_id = ${student.id} and kind = 'review' order by id desc limit 1`;
    expect(row).toEqual({ granted_by: admin.id, reason: 'Pilot package' });
  });

  it('reassigns an open review once, and the new mentor starts fresh', async () => {
    const id = await openReview();
    await sql`update public.reviews set status = 'in_progress', strengths = 'Half done' where id = ${id}`;
    expect((await call(admin, 'post', `/admin/reviews/${id}/reassign`, { mentorId: mentor.id })).status).toBe(400); // same mentor
    expect((await call(admin, 'post', `/admin/reviews/${id}/reassign`, { mentorId: student.id })).status).toBe(400); // not a mentor

    const moves = await Promise.all([
      call(admin, 'post', `/admin/reviews/${id}/reassign`, { mentorId: newMentor.id }),
      call(admin, 'post', `/admin/reviews/${id}/reassign`, { mentorId: newMentor.id }),
    ]);
    expect(moves.map((r) => r.status).sort()).toEqual([200, 409]);
    const moved = moves.find((r) => r.status === 200)!.body;
    expect(moved).toMatchObject({ mentor: { id: newMentor.id }, status: 'assigned' });

    const rows = await sql`select id, mentor_id, status, strengths from public.reviews where submission_id = (select submission_id from public.reviews where id = ${id}) order by assigned_at`;
    expect(rows).toEqual([
      { id, mentor_id: mentor.id, status: 'reassigned', strengths: 'Half done' },
      { id: moved.id, mentor_id: newMentor.id, status: 'assigned', strengths: null },
    ]);
    expect(await credits(student.id)).toBe(0); // no new round spent

    // The old mentor loses it; the new one sees it.
    expect((await call(mentor, 'get', `/mentor/reviews/${id}`)).status).toBe(404);
    expect((await call(newMentor, 'get', `/mentor/reviews/${moved.id}`)).status).toBe(200);
    const list = await call(admin, 'get', '/admin/reviews');
    expect((list.body.reviews as { id: string }[]).map((r) => r.id)).toContain(moved.id);
    expect((list.body.reviews as { id: string }[]).map((r) => r.id)).not.toContain(id);
  });

  it('won’t reassign to a mentor who isn’t active', async () => {
    const id = await openReview();
    await sql`update public.mentor_profiles set status = 'paused' where user_id = ${newMentor.id}`;
    try {
      expect((await call(admin, 'post', `/admin/reviews/${id}/reassign`, { mentorId: newMentor.id })).status).toBe(400);
    } finally {
      await sql`update public.mentor_profiles set status = 'active' where user_id = ${newMentor.id}`;
    }
  });

  it('cancels a review and returns the round exactly once', async () => {
    const id = await openReview();
    expect(await credits(student.id)).toBe(0);
    const cancels = await Promise.all([
      call(admin, 'post', `/admin/reviews/${id}/cancel`, { reason: 'Wrong file' }),
      call(admin, 'post', `/admin/reviews/${id}/cancel`),
    ]);
    expect(cancels.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await credits(student.id)).toBe(1);
    const [review] = await sql`select status from public.reviews where id = ${id}`;
    expect(review?.status).toBe('cancelled');
    // A completed review can't be cancelled or moved.
    const done = await openReview();
    await sql`update public.reviews set status = 'completed', completed_at = now() where id = ${done}`;
    expect((await call(admin, 'post', `/admin/reviews/${done}/cancel`)).status).toBe(409);
    expect((await call(admin, 'post', `/admin/reviews/${done}/reassign`, { mentorId: newMentor.id })).status).toBe(409);
  });

  it('only lets a mentor be active once they are cleared', async () => {
    const res = await call(admin, 'patch', `/admin/mentors/${newMentor.id}`, { orientationDone: false });
    expect(res.status).toBe(400);
    const paused = await call(admin, 'patch', `/admin/mentors/${newMentor.id}`, { status: 'paused', orientationDone: false, monthlyReviewLimit: 6 });
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ status: 'paused', orientationDoneAt: null, monthlyReviewLimit: 6 });
    const [signed] = await sql<[{ at: Date }]>`select confidentiality_signed_at as at from public.mentor_profiles where user_id = ${newMentor.id}`;
    const back = await call(admin, 'patch', `/admin/mentors/${newMentor.id}`, { status: 'active', orientationDone: true, confidentialitySigned: true });
    expect(back.status).toBe(200);
    // A date already recorded is kept.
    expect(back.body.confidentialitySignedAt).toBe(signed.at.toISOString());
    expect((await call(admin, 'patch', `/admin/mentors/${student.id}`, { title: 'x' })).status).toBe(404);
    expect((await call(admin, 'patch', `/admin/mentors/${newMentor.id}`, { schedulingUrl: 'http://cal.com/x' })).status).toBe(400);
  });

  describe('invites', () => {
    const invitee = `step5.invite.${randomUUID()}@d4y.local`;
    afterAll(async () => {
      await sql`delete from auth.users where email = ${invitee}`;
      await sql`delete from public.invites where email = ${invitee}`;
    });

    it('invites a mentor through Supabase, who arrives with the mentor role', async () => {
      const res = await call(admin, 'post', '/admin/mentors/invite', { email: invitee.toUpperCase(), fullName: 'Ivy Invitee' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ email: invitee, role: 'mentor' });
      const [profile] = await sql`select role, full_name from public.profiles where email = ${invitee}`;
      expect(profile).toEqual({ role: 'mentor', full_name: 'Ivy Invitee' });
      const [invite] = await sql`select invited_by, accepted_at from public.invites where email = ${invitee}`;
      expect(invite?.invited_by).toBe(admin.id);

      // The link expired before they used it: a second invite sends a new one.
      expect((await call(admin, 'post', '/admin/mentors/invite', { email: invitee })).status).toBe(201);
      // But not as a different role.
      expect((await call(admin, 'post', '/admin/mentors/invite', { email: invitee, role: 'admin' })).status).toBe(409);
    });

    it('refuses an address that already has an account, and leaves no invite behind', async () => {
      const res = await call(admin, 'post', '/admin/mentors/invite', { email: other.email });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('account_exists');
      expect(await sql`select 1 from public.invites where email = ${other.email}`).toHaveLength(0);
      const [profile] = await sql`select role from public.profiles where id = ${other.id}`;
      expect(profile?.role).toBe('student');
    });
  });
});
