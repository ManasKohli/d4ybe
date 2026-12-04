-- Same guard as assignments and events: a mistyped year in Studio would break the mentor's queue.
alter table public.reviews add constraint reviews_due_at_sane
  check (due_at between '2020-01-01Z' and '2100-01-01Z');
