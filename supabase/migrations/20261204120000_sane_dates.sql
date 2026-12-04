-- Both dates are typed by hand in Studio. A slip like the year 20261 would otherwise break the
-- student pages for everyone who sees the row; this way Studio refuses it.
alter table public.assignments add constraint assignments_due_at_sane
  check (due_at between '2020-01-01Z' and '2100-01-01Z');
alter table public.events add constraint events_starts_at_sane
  check (starts_at between '2020-01-01Z' and '2100-01-01Z');
