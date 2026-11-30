begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'platform-testimonials',
  'platform-testimonials',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = true,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists platform_testimonials_image_select on storage.objects;
create policy platform_testimonials_image_select
on storage.objects for select
to anon, authenticated
using (
  bucket_id = 'platform-testimonials'
  and name ~ '^testimonials/[A-Za-z0-9._-]+[.](jpg|jpeg|png|webp)$'
);

drop policy if exists platform_testimonials_image_insert on storage.objects;
create policy platform_testimonials_image_insert
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'platform-testimonials'
  and name ~ '^testimonials/[A-Za-z0-9._-]+[.](jpg|jpeg|png|webp)$'
  and public.is_platform_admin()
);

drop policy if exists platform_testimonials_image_delete on storage.objects;
create policy platform_testimonials_image_delete
on storage.objects for delete
to authenticated
using (
  bucket_id = 'platform-testimonials'
  and name ~ '^testimonials/[A-Za-z0-9._-]+[.](jpg|jpeg|png|webp)$'
  and public.is_platform_admin()
);

commit;
