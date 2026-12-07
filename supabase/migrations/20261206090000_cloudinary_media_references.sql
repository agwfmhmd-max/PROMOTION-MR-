begin;

-- Cloudinary references are additive. Existing Supabase Storage paths remain valid
-- and continue to be served/deleted by the legacy client code.
alter table public.financial_report_entries
  drop constraint if exists financial_report_entries_invoice_path_format;
alter table public.financial_report_entries
  add constraint financial_report_entries_invoice_path_format
  check (
    invoice_path is null
    or invoice_path ~ '^financial-reports/[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9._-]+\.(png|jpe?g|webp)$'
    or invoice_path ~ '^cloudinary:authenticated:image:private_assets/financial-reports/[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$'
  );

create or replace function public.guard_financial_report_invoice_path()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.invoice_path is null then return new; end if;
  if new.invoice_path !~ ('^financial-reports/'||new.promotion_id::text||'/'||new.report_id::text||'/[A-Za-z0-9._-]+\.(png|jpe?g|webp)$')
     and new.invoice_path !~ ('^cloudinary:authenticated:image:private_assets/financial-reports/'||new.promotion_id::text||'/'||new.report_id::text||'/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$') then
    raise exception 'INVALID_FINANCIAL_INVOICE_PATH';
  end if;
  if not exists(select 1 from public.promotion_financial_reports r where r.id=new.report_id and r.promotion_id=new.promotion_id and r.status='draft') then
    raise exception 'REPORT_NOT_DRAFT';
  end if;
  return new;
end $$;

create or replace function public.platform_update_institution_logo(_institution_id uuid, _logo_url text)
returns void
language plpgsql security definer set search_path=public as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  if _logo_url is not null
     and _logo_url !~ ('^institutions/' || _institution_id::text || '/[A-Za-z0-9._-]+\.(png|jpe?g|webp)$')
     and _logo_url !~ ('^https://res\.cloudinary\.com/[A-Za-z0-9_-]+/image/upload/public_assets/institution-logos/' || _institution_id::text || '/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$') then
    raise exception 'INVALID_INSTITUTION_LOGO_PATH';
  end if;
  update public.institutions set logo_url=_logo_url,updated_at=now() where id=_institution_id;
  if not found then raise exception 'INSTITUTION_NOT_FOUND'; end if;
end $$;
revoke all on function public.platform_update_institution_logo(uuid,text) from public,anon;
grant execute on function public.platform_update_institution_logo(uuid,text) to authenticated;

create or replace function public.update_promotion_logo_for_specialty_head(_promotion_id uuid,_logo_url text)
returns void
language plpgsql security definer set search_path=public,storage as $$
begin
  if auth.uid() is null or _promotion_id is null or _logo_url is null then raise exception 'FORBIDDEN'; end if;
  if length(_logo_url)>2048 then raise exception 'INVALID_PROMOTION_LOGO_PATH'; end if;
  if _logo_url !~ ('^promotions/'||_promotion_id::text||'/logos/[A-Za-z0-9._-]+\.(png|jpe?g|webp)$')
     and _logo_url !~ ('^https://res\.cloudinary\.com/[A-Za-z0-9_-]+/image/upload/public_assets/promotion-logos/'||_promotion_id::text||'/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$') then
    raise exception 'INVALID_PROMOTION_LOGO_PATH';
  end if;
  if not exists (
    select 1 from public.admins a
    join public.specialties s on s.id=a.specialty_id and s.promotion_id=a.promotion_id
    where a.user_id=auth.uid() and a.role='dept_admin' and coalesce(a.is_active,true)
      and a.promotion_id=_promotion_id and public.current_promotion_id()=_promotion_id
  ) then raise exception 'FORBIDDEN'; end if;
  if _logo_url not like 'https://res.cloudinary.com/%'
     and not exists(select 1 from storage.objects o where o.bucket_id='student-photos' and o.name=_logo_url) then
    raise exception 'PROMOTION_LOGO_NOT_FOUND';
  end if;
  update public.promotions set logo_url=_logo_url,updated_at=now() where id=_promotion_id;
  if not found then raise exception 'PROMOTION_NOT_FOUND'; end if;
end $$;
revoke all on function public.update_promotion_logo_for_specialty_head(uuid,text) from public,anon;
grant execute on function public.update_promotion_logo_for_specialty_head(uuid,text) to authenticated;

commit;
