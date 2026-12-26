-- Private buckets for student work and mentors' commented documents (D28, D30). The browser uploads
-- straight to Storage with a signed URL, so the bucket is what enforces size and type (section 8).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
select id, id, false, 10 * 1024 * 1024, array[
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]
from unnest(array['submissions', 'feedback']) as id;
