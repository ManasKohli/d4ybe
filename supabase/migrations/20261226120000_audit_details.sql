-- What an admin action changed (D22, step 5): the new mentor, the modules granted, the credit and
-- its reason. `target` stays the short "what it was done to" label.
alter table public.audit_log
  add column details jsonb not null default '{}' check (jsonb_typeof(details) = 'object' and pg_column_size(details) <= 4096);
