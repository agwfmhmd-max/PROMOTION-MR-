-- منصات متعددة لنفس المؤسسة ونفس رقم الدفعة: لكل منصة رمز (platform_code) ومجموعة تخصصات خاصة بها
alter table public.promotions add column if not exists platform_code text;
do $$ begin
  alter table public.promotions add constraint promotions_platform_code_format
    check (platform_code is null or platform_code ~ '^[a-z0-9]{1,16}$');
exception when duplicate_object then null; end $$;
drop index if exists public.promotions_institution_number_uniq;
create unique index if not exists promotions_institution_number_code_uniq
  on public.promotions (institution_id, number, coalesce(platform_code, ''));

do $$
declare d text; d2 text;
begin
  select pg_get_functiondef('public.platform_create_institution_promotion(uuid,text,text,text,text,integer,text,text)'::regprocedure) into d;
  d2 := replace(d, 'WHERE institution_id = v_institution.id AND number = _number', 'WHERE institution_id = v_institution.id AND number = _number AND platform_code IS NULL');
  if d2 = d then raise exception 'BASE_PATTERN_NOT_FOUND'; end if;
  execute d2;
end $$;

create or replace function public.platform_create_institution_platform_group(
  _institution_id uuid, _number integer, _platform_code text,
  _name_fr text, _name_ar text, _registration_mask text, _night_event_enabled boolean, _items jsonb)
returns public.promotions
language plpgsql security definer set search_path = public as $$
declare
  v_inst public.institutions; v_code text; v_slug text; v_mask text; v public.promotions;
  v_expected integer; v_added integer; v_sid bigint; legacy public.settings;
begin
  if auth.uid() is null or not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  select * into v_inst from public.institutions where id = _institution_id;
  if not found then raise exception 'INSTITUTION_NOT_FOUND'; end if;
  if _number is null or _number < 1 or _number > 999 then raise exception 'INVALID_NUMBER'; end if;
  v_code := nullif(lower(btrim(coalesce(_platform_code, ''))), '');
  if v_code is not null and v_code !~ '^[a-z0-9]{1,16}$' then raise exception 'INVALID_PLATFORM_CODE'; end if;
  if v_code is null and exists (select 1 from public.promotions p where p.institution_id = v_inst.id and p.number = _number) then
    raise exception 'PLATFORM_CODE_REQUIRED';
  end if;
  v_mask := upper(btrim(coalesce(_registration_mask, '')));
  if length(v_mask) not between 2 and 32 or v_mask !~ '^[A-Z0-9#-]+$' or strpos(v_mask, '#') = 0 then raise exception 'INVALID_REGISTRATION_MASK'; end if;
  if jsonb_typeof(_items) is distinct from 'array' then raise exception 'SPECIALTIES_REQUIRED'; end if;
  select count(*)::integer into v_expected from jsonb_array_elements(_items) item where length(btrim(coalesce(item->>'name',''))) between 2 and 120;
  if v_expected < 1 or v_expected > 100 or v_expected <> jsonb_array_length(_items) then raise exception 'SPECIALTIES_COUNT_INVALID'; end if;
  if v_expected <> (select count(distinct lower(btrim(item->>'name'))) from jsonb_array_elements(_items) item) then raise exception 'SPECIALTIES_DUPLICATE'; end if;
  if exists (
    select 1 from jsonb_array_elements(_items) item
    join public.specialties s on lower(s.name) = lower(btrim(item->>'name'))
    join public.promotions p on p.id = s.promotion_id
    where p.institution_id = v_inst.id and p.number = _number
  ) then raise exception 'SPECIALTY_ALREADY_IN_OTHER_PLATFORM'; end if;
  if exists (select 1 from public.promotions p where p.institution_id = v_inst.id and p.number = _number and coalesce(p.platform_code, '') = coalesce(v_code, '')) then
    raise exception 'PROMO_EXISTS';
  end if;
  v_slug := v_inst.slug || case when v_code is null then '' else '-' || v_code end || '-promo-' || _number::text;
  if exists (select 1 from public.promotions where slug = v_slug) then raise exception 'PROMO_SLUG_EXISTS'; end if;

  insert into public.promotions (institution_id, number, slug, domain, domain_status, name_fr, name_ar, created_by, platform_code, registration_mask, night_event_enabled)
  values (v_inst.id, _number, v_slug, null, 'pending', nullif(btrim(_name_fr), ''), nullif(btrim(_name_ar), ''), auth.uid(), v_code, v_mask, coalesce(_night_event_enabled, true))
  returning * into v;

  perform pg_advisory_xact_lock(hashtext('settings_new_row'));
  select coalesce(max(id), 0) + 1 into v_sid from public.settings;
  begin
    insert into public.settings (id, promotion_id) values (v_sid, v.id);
  exception when others then
    begin
      select s.* into legacy from public.settings s join public.promotions p on p.id = s.promotion_id and p.is_default limit 1;
      if legacy.id is not null then
        insert into public.settings select (jsonb_populate_record(null::public.settings,
          to_jsonb(legacy) - 'specialty_counts_override' - 'total_graduates_override' - 'graduation_date' - 'night_party_date' - 'platform_name'
          || jsonb_build_object('id', v_sid, 'promotion_id', v.id))).*;
      end if;
    exception when others then null;
    end;
  end;

  v_added := public.platform_add_promotion_specialties(v.id, _items);
  if v_added <> v_expected then raise exception 'SPECIALTIES_INSERT_INCOMPLETE'; end if;
  if v_expected = 1 then
    update public.promotions set single_specialty_enabled = true where id = v.id;
  end if;
  select * into v from public.promotions where id = v.id;
  return v;
end $$;
revoke all on function public.platform_create_institution_platform_group(uuid, integer, text, text, text, text, boolean, jsonb) from public, anon;
grant execute on function public.platform_create_institution_platform_group(uuid, integer, text, text, text, text, boolean, jsonb) to authenticated;
