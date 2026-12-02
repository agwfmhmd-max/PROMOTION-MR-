begin;

alter table public.admins
  add column if not exists is_committee_admin boolean not null default false;

-- Replace only specialty-based unique constraints/indexes. The replacement below
-- keeps the existing one-regular-admin-per-specialty rule while allowing extra
-- committee accounts to be explicitly marked by the server-side create route.
do $$
declare
  v_constraint record;
  v_index record;
begin
  for v_constraint in
    select c.conname
    from pg_constraint c
    join lateral unnest(c.conkey) with ordinality as key_col(attnum, ordinality) on true
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = key_col.attnum
    where c.conrelid = 'public.admins'::regclass
      and c.contype = 'u'
    group by c.conname
    having bool_or(a.attname = 'specialty_id')
      and bool_and(a.attname = any(array['promotion_id','specialty_id','role','is_active','is_platform']::name[]))
  loop
    execute format('alter table public.admins drop constraint %I', v_constraint.conname);
  end loop;

  for v_index in
    select ns.nspname, idx.relname
    from pg_index i
    join pg_class tbl on tbl.oid = i.indrelid
    join pg_class idx on idx.oid = i.indexrelid
    join pg_namespace ns on ns.oid = idx.relnamespace
    join lateral unnest(i.indkey) with ordinality as key_col(attnum, ordinality) on true
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = key_col.attnum
    where i.indrelid = 'public.admins'::regclass
      and i.indisunique
      and not i.indisprimary
      and key_col.ordinality <= i.indnkeyatts
      and not exists (
        select 1 from pg_constraint c
        where c.conindid = i.indexrelid and c.conrelid = i.indrelid
      )
    group by ns.nspname, idx.relname, i.indnkeyatts
    having bool_or(a.attname = 'specialty_id')
      and bool_and(a.attname = any(array['promotion_id','specialty_id','role','is_active','is_platform']::name[]))
      and count(*) = i.indnkeyatts
  loop
    execute format('drop index if exists %I.%I', v_index.nspname, v_index.relname);
  end loop;
end $$;

create unique index if not exists admins_one_regular_dept_admin_per_specialty_uidx
  on public.admins (promotion_id, specialty_id)
  where role = 'dept_admin' and is_committee_admin = false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.admins'::regclass
      and conname = 'admins_committee_admin_role_check'
  ) then
    alter table public.admins
      add constraint admins_committee_admin_role_check
      check (not is_committee_admin or (role = 'dept_admin' and promotion_id is not null and specialty_id is not null));
  end if;
end $$;

create or replace function public.validate_committee_admin_scope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not new.is_committee_admin then return new; end if;
  if new.role <> 'dept_admin' or new.promotion_id is null or new.specialty_id is null then
    raise exception 'INVALID_COMMITTEE_ADMIN';
  end if;
  if not exists (
    select 1 from public.promotions p
    where p.id = new.promotion_id and p.single_specialty_enabled is true
  ) or (select count(*) from public.specialties s where s.promotion_id = new.promotion_id) <> 1
    or not exists (
      select 1 from public.specialties s
      where s.id = new.specialty_id and s.promotion_id = new.promotion_id
    ) then
    raise exception 'COMMITTEE_ADMIN_SINGLE_SPECIALTY_REQUIRED';
  end if;
  if auth.role() is distinct from 'service_role' and not exists (
    select 1 from public.admins a
    where a.user_id = auth.uid()
      and a.role = 'super_admin'
      and coalesce(a.is_active, true)
      and (a.is_platform is true or a.promotion_id = new.promotion_id)
  ) then
    raise exception 'FORBIDDEN';
  end if;
  return new;
end $$;
revoke all on function public.validate_committee_admin_scope() from public, anon, authenticated;

drop trigger if exists admins_validate_committee_admin_scope on public.admins;
create trigger admins_validate_committee_admin_scope
  before insert or update of promotion_id, specialty_id, role, is_committee_admin
  on public.admins
  for each row execute function public.validate_committee_admin_scope();

commit;
