-- رئيس الدفعة: لا يحذف تخصصاً أبداً، ولا يضيف/يعدّل إلا إذا منحه المشرف الرئيسي الصلاحية لهذه الدفعة.
alter table public.promotions add column if not exists head_can_manage_specialties boolean not null default false;

create or replace function public.platform_set_head_specialty_management(_promotion_id uuid, _allowed boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  update public.promotions set head_can_manage_specialties = coalesce(_allowed, false), updated_at = now() where id = _promotion_id;
  if not found then raise exception 'PROMOTION_NOT_FOUND'; end if;
  return coalesce(_allowed, false);
end $$;
revoke all on function public.platform_set_head_specialty_management(uuid, boolean) from public, anon;
grant execute on function public.platform_set_head_specialty_management(uuid, boolean) to authenticated;

create or replace function public.guard_specialties_head_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_promo uuid := coalesce(new.promotion_id, old.promotion_id); v_flag boolean;
begin
  if auth.uid() is null or public.is_platform_admin() then return coalesce(new, old); end if;
  if exists (select 1 from public.admins a
             where a.user_id = auth.uid() and a.role = 'super_admin' and coalesce(a.is_active, true)
               and a.is_platform is not true and a.promotion_id = v_promo) then
    if tg_op = 'DELETE' then raise exception 'SPECIALTY_DELETE_NOT_ALLOWED'; end if;
    select p.head_can_manage_specialties into v_flag from public.promotions p where p.id = v_promo;
    if not coalesce(v_flag, false) then raise exception 'SPECIALTY_MANAGEMENT_NOT_ALLOWED'; end if;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists guard_specialties_head on public.specialties;
create trigger guard_specialties_head
  before insert or update or delete on public.specialties
  for each row execute function public.guard_specialties_head_changes();
