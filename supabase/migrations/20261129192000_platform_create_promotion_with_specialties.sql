begin;

-- Create one graduation cohort under its actual institution and attach the chosen
-- specialty set in the same transaction. Any specialty failure rolls back the promotion.
create or replace function public.platform_create_institution_promotion_with_specialties(
  _institution_id uuid,
  _institution_slug text,
  _institution_name_ar text,
  _institution_name_fr text,
  _institution_short text,
  _number integer,
  _name_fr text,
  _name_ar text,
  _registration_mask text,
  _night_event_enabled boolean,
  _items jsonb
)
returns public.promotions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_promotion public.promotions;
  v_expected integer;
  v_added integer;
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'FORBIDDEN';
  end if;
  if jsonb_typeof(_items) is distinct from 'array' then
    raise exception 'SPECIALTIES_REQUIRED';
  end if;

  select count(*)::integer
    into v_expected
  from (
    select lower(btrim(item ->> 'name')) as specialty_name
    from jsonb_array_elements(_items) as item
  ) items
  where length(specialty_name) between 2 and 120;

  if v_expected < 2 or v_expected > 100 then
    raise exception 'SPECIALTIES_COUNT_INVALID';
  end if;
  if v_expected <> jsonb_array_length(_items) then
    raise exception 'SPECIALTY_NAME_INVALID';
  end if;
  if v_expected <> (
    select count(distinct lower(btrim(item ->> 'name')))
    from jsonb_array_elements(_items) as item
  ) then
    raise exception 'SPECIALTIES_DUPLICATE';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(_items) as item
    where length(btrim(coalesce(item ->> 'name_fr', ''))) > 120
       or length(btrim(coalesce(item ->> 'code', ''))) > 32
  ) then
    raise exception 'SPECIALTY_VALUE_TOO_LONG';
  end if;

  v_promotion := public.platform_create_institution_promotion_with_options(
    _institution_id,
    _institution_slug,
    _institution_name_ar,
    _institution_name_fr,
    _institution_short,
    _number,
    _name_fr,
    _name_ar,
    _registration_mask,
    _night_event_enabled
  );

  v_added := public.platform_add_promotion_specialties(v_promotion.id, _items);
  if v_added <> v_expected then
    raise exception 'SPECIALTIES_INSERT_INCOMPLETE';
  end if;
  return v_promotion;
end;
$$;

revoke all on function public.platform_create_institution_promotion_with_specialties(uuid,text,text,text,text,integer,text,text,text,boolean,jsonb) from public, anon;
grant execute on function public.platform_create_institution_promotion_with_specialties(uuid,text,text,text,text,integer,text,text,text,boolean,jsonb) to authenticated, service_role;

comment on function public.platform_create_institution_promotion_with_specialties(uuid,text,text,text,text,integer,text,text,text,boolean,jsonb)
is 'Atomically creates a promotion under its parent institution and attaches its selected graduating specialties. Developer: Mohamed Dah Agove.';

commit;
