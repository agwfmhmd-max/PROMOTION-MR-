begin;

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
