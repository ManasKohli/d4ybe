-- The pilot cohort and its assignments, taken from the program's module outlines
-- (d4yfe src/data/modules.ts). Run by hand, once per hosted project: docs/runbook.md section 7.
-- Safe to run again: it only adds what's missing (by id, so renaming is fine) and never
-- changes an existing row.
--
-- Not here, because the facts aren't settled yet (add them in Studio): cohort dates, due dates,
-- live sessions, and school requirements, which must be checked against each school's own page.
begin;

insert into public.cohorts (id, name, capacity) values
  ('d4b00000-0000-4000-a000-000000000001', 'Pilot cohort', 25)
on conflict (id) do nothing;

insert into public.assignments (id, cohort_id, module_slug, title, answer_spec) values
  ('d4b00000-0000-4000-a000-000000000101', 'd4b00000-0000-4000-a000-000000000001', 'applicant-strategy', 'Planning checklist and timeline', '{file}'),
  ('d4b00000-0000-4000-a000-000000000102', 'd4b00000-0000-4000-a000-000000000001', 'dat', 'Study plan and diagnostic', '{file}'),
  ('d4b00000-0000-4000-a000-000000000103', 'd4b00000-0000-4000-a000-000000000001', 'casper', 'Practice set: 2 video and 3 typed responses', '{video_link,video_link,text,text,text}'),
  ('d4b00000-0000-4000-a000-000000000104', 'd4b00000-0000-4000-a000-000000000001', 'personal-statement', 'Draft 1 for content review', '{file}'),
  ('d4b00000-0000-4000-a000-000000000105', 'd4b00000-0000-4000-a000-000000000001', 'personal-statement', 'Final draft for proofread', '{file}'),
  ('d4b00000-0000-4000-a000-000000000106', 'd4b00000-0000-4000-a000-000000000001', 'application-entries', 'Experience log and 3 entries', '{file}'),
  ('d4b00000-0000-4000-a000-000000000107', 'd4b00000-0000-4000-a000-000000000001', 'interview', 'Recorded practice answers', '{video_link}')
on conflict (id) do nothing;

commit;
