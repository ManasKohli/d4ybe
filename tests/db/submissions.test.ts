import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { UploadTarget } from '../../src/lib/storage.js';
import { saveReview, type ReviewContent } from '../../src/modules/mentor/mentor.repository.js';
import { authAdmin, hasDb, SEED, signIn, TEST_SUPABASE_URL, testDb } from '../helpers/db.js';
import { buildTestApp } from '../helpers/test-app.js';

// Submissions and reviews end to end, with real sessions and real Storage. Everyone here is a
// throwaway account: volunteer hours outlive the student, so the seed mentor must not earn any.
describe.skipIf(!hasDb)('submissions and reviews', () => {
  const sql = testDb();
  const key = process.env.TEST_SUPABASE_SECRET_KEY ?? 'unused-without-a-database';
  const app = buildTestApp({ env: { SUPABASE_URL: TEST_SUPABASE_URL, SUPABASE_SECRET_KEY: key }, sql });

  interface Person {
    id: string;
    token: string;
  }
  let student: Person;
  let otherStudent: Person;
  let mentor: Person;
  let otherMentor: Person;
  let cohort: string;
  const uploads: string[] = [];

  const createPerson = async (): Promise<Person> => {
    const email = `step4.${randomUUID()}@d4y.local`;
    const res = await authAdmin('users', { email, password: SEED.password, email_confirm: true });
    const { id } = (await res.json()) as { id: string };
    return { id, token: await signIn(email) };
  };
  const createMentor = async (): Promise<Person> => {
    const person = await createPerson();
    await sql`update public.profiles set role = 'mentor', full_name = 'Test Mentor' where id = ${person.id}`;
    await sql`insert into public.mentor_profiles (user_id, status, orientation_done_at, confidentiality_signed_at) values (${person.id}, 'active', now(), now())`;
    return person;
  };
  const call = (who: Person, method: 'get' | 'post' | 'put', path: string, body?: object) =>
    request(app)[method](path).set('Authorization', `Bearer ${who.token}`).send(body);

  const createAssignment = async (answerSpec = ['text'], needsReview = true): Promise<string> => {
    const [row] = await sql<[{ id: string }]>`
      insert into public.assignments (cohort_id, module_slug, title, answer_spec, needs_review)
      values (${cohort}, 'casper', ${'x'.repeat(200)}, ${answerSpec}, ${needsReview}) returning id`;
    return row.id;
  };
  const grantRounds = (delta: number) =>
    sql`insert into public.credit_ledger (student_id, kind, delta, reason) values (${student.id}, 'review', ${delta}, 'test')`;
  const rounds = async () => {
    const [row] = await sql<[{ n: number }]>`select coalesce(sum(delta), 0)::int as n from public.credit_ledger where student_id = ${student.id}`;
    return row.n;
  };
  const text = { items: [{ kind: 'text', label: 'Typed 1', body: 'My answer' }], note: 'Please check the ending' };
  const submit = (assignment: string, body: object = text, who = student) =>
    call(who, 'post', `/student/assignments/${assignment}/submissions`, body);
  const firstReview = async () => {
    const res = await call(mentor, 'get', '/mentor/reviews');
    return (res.body as { reviews: { id: string }[] }).reviews[0]!.id;
  };
  const feedback = {
    scores: { 'Critical thinking': 4, Communication: 3, Empathy: 2, 'Decision-making': 1 },
    strengths: 'Clear',
    priorities: ['Slow down'],
    followUp: 'Why this school?',
  };
  const upload = async (res: request.Response, type = 'application/pdf') => {
    const target = res.body as UploadTarget;
    const put = await fetch(target.signedUrl, { method: 'PUT', headers: { 'Content-Type': type }, body: 'file contents' });
    if (put.ok) uploads.push(`${target.bucket}/${target.path}`);
    return put.ok;
  };

  beforeAll(async () => {
    [student, otherStudent, mentor, otherMentor] = await Promise.all([createPerson(), createPerson(), createMentor(), createMentor()]);
    const [row] = await sql<[{ id: string }]>`insert into public.cohorts (name) values (${`step4 ${randomUUID()}`}) returning id`;
    cohort = row.id;
    for (const { id } of [student, otherStudent]) {
      await sql`update public.student_profiles set cohort_id = ${cohort}, primary_mentor_id = ${mentor.id} where user_id = ${id}`;
      await sql`insert into public.enrollments (student_id, module_slug, source) values (${id}, 'casper', 'admin')`;
    }
  });

  // Every test starts with no work, no hours and no rounds, so they pass in any order.
  beforeEach(async () => {
    await sql`delete from public.submissions where student_id in (${student.id}, ${otherStudent.id})`;
    await sql`delete from public.volunteer_hours where mentor_id = ${mentor.id}`;
    await sql`delete from public.assignments where cohort_id = ${cohort}`;
    const left = await rounds();
    if (left) await grantRounds(-left);
  });

  afterAll(async () => {
    for (const path of uploads) {
      await fetch(`${TEST_SUPABASE_URL}/storage/v1/object/${path}`, { method: 'DELETE', headers: { apikey: key } });
    }
    await sql`delete from auth.users where id in (${student.id}, ${otherStudent.id})`;
    await sql`delete from auth.users where id in (${mentor.id}, ${otherMentor.id})`;
    await sql`delete from public.assignments where cohort_id = ${cohort}`;
    await sql`delete from public.cohorts where id = ${cohort}`;
    await sql.end();
  });

  it('carries work from upload to feedback, files included', async () => {
    await grantRounds(1);
    const assignment = await createAssignment(['file', 'video_link', 'text']);
    const target = await call(student, 'post', `/student/assignments/${assignment}/upload-url`, { fileName: 'My Essay.pdf' });
    expect(target.status).toBe(200);
    const items = [
      { kind: 'file', label: 'Your file', path: target.body.path, fileName: 'ignored.pdf' },
      { kind: 'video_link', label: 'Video 1', videoUrl: ' https://youtu.be/abc ' },
      { kind: 'text', label: 'Typed 1', body: 'My answer' },
    ];
    expect((await submit(assignment, { items })).status).toBe(400); // not uploaded yet
    expect(await upload(target, 'image/png')).toBe(false); // the bucket refuses other types
    expect(await upload(target)).toBe(true);
    expect(await upload(target)).toBe(false); // and overwrites

    const sent = await submit(assignment, { items, note: 'Hi' });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ version: 1 });
    expect(await rounds()).toBe(0);

    const id = await firstReview();
    const review = await call(mentor, 'get', `/mentor/reviews/${id}`);
    expect(review.body).toMatchObject({ status: 'new', note: 'Hi', moduleSlug: 'casper', criteria: Object.keys(feedback.scores) });
    const { dueAt, submittedAt } = review.body as { dueAt: string; submittedAt: string };
    expect(Date.parse(dueAt) - Date.parse(submittedAt)).toBe(7 * 24 * 60 * 60 * 1000);
    expect(review.body.answers).toMatchObject([
      { kind: 'file', fileName: 'my-essay.pdf' },
      { kind: 'video_link', videoUrl: 'https://youtu.be/abc' },
      { kind: 'text', body: 'My answer' },
    ]);
    expect(JSON.stringify(review.body)).not.toContain(student.id); // no storage path
    const file = await call(mentor, 'get', `/mentor/reviews/${id}/answers/${review.body.answers[0].id}/file`);
    const download = await fetch(file.body.url as string);
    expect(download.headers.get('content-disposition')).toContain('attachment');
    expect(await download.text()).toBe('file contents');

    const draft = await call(mentor, 'put', `/mentor/reviews/${id}`, { strengths: 'So far so good', scores: { Empathy: 2 } });
    expect(draft.body).toMatchObject({ status: 'in-review', strengths: 'So far so good', scores: { Empathy: 2 } });
    expect((await call(student, 'get', '/student/feedback')).body).toEqual({ feedback: [] }); // drafts stay private

    const commented = await call(mentor, 'post', `/mentor/reviews/${id}/feedback-upload-url`, { fileName: 'Comments.pdf' });
    const body = { feedbackFilePath: commented.body.path as string, priorities: ['One', '', ''] };
    expect((await call(mentor, 'put', `/mentor/reviews/${id}`, body)).status).toBe(400); // not uploaded yet
    expect(await upload(commented)).toBe(true);
    const saved = await call(mentor, 'put', `/mentor/reviews/${id}`, body);
    expect(saved.body).toMatchObject({ feedbackFileName: 'comments.pdf', priorities: ['One'] });
    // Completing without naming the file keeps the one saved with the draft.
    const done = await call(mentor, 'post', `/mentor/reviews/${id}/complete`, feedback);
    expect(done.body).toMatchObject({ status: 'completed', feedbackFileName: 'comments.pdf' });

    expect((await call(student, 'get', `/student/feedback/${id}`)).body).toMatchObject({ ...feedback, feedbackFileName: 'comments.pdf' });
    const mine = await call(student, 'get', `/student/reviews/${id}/feedback-file`);
    expect(mine.body.fileName).toBe('comments.pdf');
    expect((await fetch(mine.body.url as string)).status).toBe(200);
    expect((await call(otherStudent, 'get', `/student/reviews/${id}/feedback-file`)).status).toBe(404);

    const dashboard = await call(mentor, 'get', '/mentor/dashboard');
    expect(dashboard.body).toEqual({ reviews: [], thisMonth: { reviews: 1, reviewLimit: 0, hours: 1.5 } });
    const hours = await call(mentor, 'get', '/mentor/hours');
    expect(hours.body.entries).toMatchObject([{ source: 'review', hours: 1.5 }]);
  });

  it('spends the last round once, however the requests race', async () => {
    await grantRounds(1);
    const [a, b] = [await createAssignment(), await createAssignment()];
    const results = await Promise.all([submit(a), submit(a), submit(b), submit(b)]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409, 409, 409]);
    expect(await rounds()).toBe(0);
    const saved = await sql`select id from public.submissions where student_id = ${student.id}`;
    expect(saved).toHaveLength(1);
  });

  it('waits its turn behind the student’s lock, then gives up', async () => {
    await grantRounds(1);
    const assignment = await createAssignment();
    await sql.begin(async (tx) => {
      await tx`select 1 from public.student_profiles where user_id = ${student.id} for update`;
      expect((await submit(assignment)).status).toBe(503);
    });
    expect((await submit(assignment)).status).toBe(201);
  }, 15_000); // waits out the 3-second lock limit

  it('saves nothing without a round or a mentor, and needs neither when there is no review', async () => {
    const assignment = await createAssignment();
    await sql`insert into public.credit_ledger (student_id, kind, delta, reason) values (${student.id}, 'one_on_one', 1, 'test')`;
    expect((await submit(assignment)).body.error.code).toBe('no_rounds_left');
    await sql`insert into public.credit_ledger (student_id, kind, delta, reason) values (${student.id}, 'one_on_one', -1, 'test')`;

    await grantRounds(1);
    await sql`update public.mentor_profiles set status = 'paused' where user_id = ${mentor.id}`;
    expect((await submit(assignment)).body.error.code).toBe('no_mentor');
    await sql`update public.mentor_profiles set status = 'active' where user_id = ${mentor.id}`;
    await sql`update auth.users set banned_until = now() + interval '1 day' where id = ${mentor.id}`;
    expect((await submit(assignment)).body.error.code).toBe('no_mentor');
    await sql`update auth.users set banned_until = null where id = ${mentor.id}`;
    await sql`update public.student_profiles set primary_mentor_id = null where user_id = ${student.id}`;
    expect((await submit(assignment)).body.error.code).toBe('no_mentor');
    expect(await sql`select id from public.submissions where student_id = ${student.id}`).toHaveLength(0);

    expect((await submit(await createAssignment(['text'], false))).status).toBe(201);
    expect(await rounds()).toBe(1);
    await sql`update public.student_profiles set primary_mentor_id = ${mentor.id} where user_id = ${student.id}`;
  });

  it('takes a new version only after feedback, and spends another round', async () => {
    await grantRounds(2);
    const assignment = await createAssignment();
    await submit(assignment);
    expect((await submit(assignment)).body.error.code).toBe('already_submitted');
    await call(mentor, 'post', `/mentor/reviews/${await firstReview()}/complete`, feedback);
    expect((await submit(assignment)).body).toMatchObject({ version: 2 });
    expect(await rounds()).toBe(0);

    // A cancelled review counts too: the student may send it again.
    await sql`update public.reviews set status = 'cancelled' where id = ${await firstReview()}`;
    await grantRounds(1);
    expect((await submit(assignment)).body).toMatchObject({ version: 3 });
  });

  it('refuses answers that don’t fit, other people’s files and assignments out of reach', async () => {
    await grantRounds(1);
    const assignment = await createAssignment(['file']);
    expect((await submit(assignment)).status).toBe(400);
    const theirs = await call(otherStudent, 'post', `/student/assignments/${assignment}/upload-url`, { fileName: 'a.pdf' });
    await upload(theirs);
    const stolen = { items: [{ kind: 'file', label: 'File', path: theirs.body.path as string }] };
    expect((await submit(assignment, stolen)).status).toBe(400);
    expect((await submit(await createAssignment(), { items: [{ kind: 'text', label: 'x', body: 'a\u0000b' }] })).status).toBe(400);

    await sql`update public.assignments set module_slug = 'dat' where id = ${assignment}`;
    expect((await submit(assignment)).status).toBe(404);
    expect((await call(student, 'post', `/student/assignments/${assignment}/upload-url`, { fileName: 'a.pdf' })).status).toBe(404);
    expect(await rounds()).toBe(1);
  });

  it('keeps reviews to their own mentor, and to mentors who are cleared', async () => {
    await grantRounds(1);
    await submit(await createAssignment());
    const id = await firstReview();
    const routes = [
      ['get', `/mentor/reviews/${id}`],
      ['put', `/mentor/reviews/${id}`, {}],
      ['get', `/mentor/reviews/${id}/answers/${randomUUID()}/file`],
      ['post', `/mentor/reviews/${id}/feedback-upload-url`, { fileName: 'a.pdf' }],
      ['post', `/mentor/reviews/${id}/complete`, feedback],
    ] as const;
    for (const [method, path, body] of routes) {
      expect((await call(otherMentor, method, path, body)).status, path).toBe(404);
      expect((await call(student, method, path, body)).status, path).toBe(403);
    }
    expect((await call(otherMentor, 'get', '/mentor/reviews')).body).toEqual({ reviews: [] });

    for (const column of ['confidentiality_signed_at', 'orientation_done_at']) {
      await sql`update public.mentor_profiles set status = 'onboarding', ${sql(column)} = null where user_id = ${mentor.id}`;
      expect((await call(mentor, 'get', `/mentor/reviews/${id}`)).body.error.code, column).toBe('mentor_not_cleared');
      await sql`update public.mentor_profiles set status = 'active', ${sql(column)} = now() where user_id = ${mentor.id}`;
    }
  });

  it('opens files from that review only', async () => {
    await grantRounds(2);
    const assignment = await createAssignment(['file']);
    const target = await call(student, 'post', `/student/assignments/${assignment}/upload-url`, { fileName: 'a.pdf' });
    await upload(target);
    await submit(assignment, { items: [{ kind: 'file', label: 'File', path: target.body.path as string }] });
    const withFile = await firstReview();
    const review = await call(mentor, 'get', `/mentor/reviews/${withFile}`);
    const answer = review.body.answers[0].id as string;
    await submit(await createAssignment());
    const list = (await call(mentor, 'get', '/mentor/reviews')).body as { reviews: { id: string }[] };
    const other = list.reviews.find((r) => r.id !== withFile)!.id;
    expect((await call(mentor, 'get', `/mentor/reviews/${withFile}/answers/${answer}/file`)).status).toBe(200);
    expect((await call(mentor, 'get', `/mentor/reviews/${other}/answers/${answer}/file`)).status).toBe(404);

    const comments = await call(mentor, 'post', `/mentor/reviews/${other}/feedback-upload-url`, { fileName: 'a.pdf' });
    await upload(comments);
    const body = { ...feedback, feedbackFilePath: comments.body.path as string };
    expect((await call(mentor, 'post', `/mentor/reviews/${withFile}/complete`, body)).status).toBe(400);
  });

  it('completes a review once, with the whole rubric, and never after it moved away', async () => {
    await grantRounds(1);
    await submit(await createAssignment());
    const id = await firstReview();
    const complete = (body: object = feedback) => call(mentor, 'post', `/mentor/reviews/${id}/complete`, body);

    expect((await complete({ ...feedback, scores: { Empathy: 2 } })).status).toBe(400);
    expect((await complete({ ...feedback, scores: { ...feedback.scores, Style: 2 } })).status).toBe(400);
    expect((await complete({ ...feedback, scores: { ...feedback.scores, Empathy: 5 } })).status).toBe(400);
    expect((await call(mentor, 'put', `/mentor/reviews/${id}`, { scores: { Style: 2 } })).status).toBe(400);

    await sql`update public.reviews set status = 'reassigned' where id = ${id}`;
    expect((await complete()).status).toBe(404);
    await sql`update public.reviews set status = 'assigned' where id = ${id}`;

    const results = await Promise.all([complete(), complete()]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect((await call(mentor, 'put', `/mentor/reviews/${id}`, {})).status).toBe(409);
    // A draft save that passed its first check before the review was completed.
    const late: ReviewContent = { status: 'in_progress', scores: {}, strengths: null, priorities: [], follow_up: null, file: null };
    expect(await saveReview(sql, mentor.id, id, late)).toBe(false);

    // Reopened by an admin for a correction: it can be completed again, for the same hours.
    await sql`update public.reviews set status = 'in_progress', completed_at = null where id = ${id}`;
    expect((await complete()).status).toBe(200);
    expect((await call(mentor, 'get', '/mentor/hours')).body.entries).toHaveLength(1);
    expect((await call(otherMentor, 'get', '/mentor/hours')).body.entries).toEqual([]);
  });

  it('logs hours by hand, but not for the future', async () => {
    const log = (date: string) => call(mentor, 'post', '/mentor/hours', { date, activity: 'Session: CASPer', hours: 0.5 });
    expect((await log('2099-01-01')).status).toBe(400);
    expect((await log('0000-01-01')).status).toBe(400);
    const res = await log('2026-11-02');
    expect(res.status).toBe(201);
    expect(res.body.entries).toMatchObject([{ date: '2026-11-02', hours: 0.5, source: 'manual', student: null }]);
  });
});
