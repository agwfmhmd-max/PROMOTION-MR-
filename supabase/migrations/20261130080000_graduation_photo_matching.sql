begin;

alter table public.promotions
  add column if not exists graduation_photos_enabled boolean not null default false,
  add column if not exists graduation_photos_enabled_at timestamptz,
  add column if not exists graduation_photos_enabled_by uuid references auth.users(id) on delete set null;

create unique index if not exists graduate_accounts_id_promotion_id_uidx
  on public.graduate_accounts(id, promotion_id);

create table if not exists public.graduation_face_profiles (
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  account_id uuid not null,
  descriptor double precision[] not null check (cardinality(descriptor) = 128),
  consent_version text not null,
  consented_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (promotion_id, account_id),
  constraint graduation_face_profiles_account_promotion_fkey
    foreign key (account_id, promotion_id)
    references public.graduate_accounts(id, promotion_id) on delete cascade
);

create table if not exists public.graduation_photo_batches (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  created_by uuid not null references auth.users(id),
  expected_count integer not null check (expected_count between 1 and 500),
  uploaded_count integer not null default 0 check (uploaded_count >= 0),
  processed_count integer not null default 0 check (processed_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  status text not null default 'uploading' check (status in ('uploading','processing','complete','partial')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (id, promotion_id)
);
create index if not exists graduation_photo_batches_promotion_created_idx
  on public.graduation_photo_batches(promotion_id, created_at desc);

create table if not exists public.graduation_photos (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  batch_id uuid not null,
  public_id text not null unique,
  format text not null check (format in ('jpg','jpeg','png','webp')),
  version bigint not null check (version > 0),
  width integer not null check (width between 1 and 30000),
  height integer not null check (height between 1 and 30000),
  face_count integer not null default 0 check (face_count between 0 and 50),
  status text not null default 'unmatched' check (status in ('matched','needs_review','unmatched')),
  uploaded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (id, promotion_id),
  constraint graduation_photos_batch_promotion_fkey
    foreign key (batch_id, promotion_id)
    references public.graduation_photo_batches(id, promotion_id) on delete cascade
);
create index if not exists graduation_photos_batch_created_idx
  on public.graduation_photos(batch_id, created_at);

create table if not exists public.graduation_photo_upload_tickets (
  promotion_id uuid not null,
  batch_id uuid not null,
  asset_id uuid not null,
  created_by uuid not null references auth.users(id),
  status text not null default 'reserved' check (status in ('reserved','registered')),
  photo_id uuid,
  created_at timestamptz not null default now(),
  primary key (batch_id, asset_id),
  constraint graduation_photo_upload_tickets_batch_fkey
    foreign key (batch_id, promotion_id)
    references public.graduation_photo_batches(id, promotion_id) on delete cascade,
  constraint graduation_photo_upload_tickets_photo_fkey
    foreign key (photo_id, promotion_id)
    references public.graduation_photos(id, promotion_id) on delete cascade
);
create index if not exists graduation_photo_upload_tickets_promotion_batch_idx
  on public.graduation_photo_upload_tickets(promotion_id, batch_id, status);

create table if not exists public.graduation_photo_face_detections (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  photo_id uuid not null,
  face_index integer not null check (face_index between 0 and 49),
  nearest_account_id uuid,
  distance double precision check (distance is null or distance >= 0),
  match_state text not null check (match_state in ('confirmed','review','unmatched')),
  created_at timestamptz not null default now(),
  unique (photo_id, face_index),
  unique (id, promotion_id),
  constraint graduation_photo_faces_photo_promotion_fkey
    foreign key (photo_id, promotion_id)
    references public.graduation_photos(id, promotion_id) on delete cascade,
  constraint graduation_photo_faces_account_promotion_fkey
    foreign key (nearest_account_id, promotion_id)
    references public.graduate_accounts(id, promotion_id) on delete cascade
);

create table if not exists public.graduation_photo_matches (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  photo_id uuid not null,
  account_id uuid not null,
  face_detection_id uuid not null,
  distance double precision not null check (distance >= 0),
  status text not null check (status in ('confirmed','review','rejected')),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (photo_id, account_id),
  constraint graduation_photo_matches_photo_promotion_fkey
    foreign key (photo_id, promotion_id)
    references public.graduation_photos(id, promotion_id) on delete cascade,
  constraint graduation_photo_matches_account_promotion_fkey
    foreign key (account_id, promotion_id)
    references public.graduate_accounts(id, promotion_id) on delete cascade,
  constraint graduation_photo_matches_face_promotion_fkey
    foreign key (face_detection_id, promotion_id)
    references public.graduation_photo_face_detections(id, promotion_id) on delete cascade
);
create index if not exists graduation_photo_matches_account_status_idx
  on public.graduation_photo_matches(promotion_id, account_id, status, created_at desc);
create index if not exists graduation_photo_matches_review_idx
  on public.graduation_photo_matches(promotion_id, status, created_at desc) where status = 'review';

alter table public.graduation_face_profiles enable row level security;
alter table public.graduation_photo_batches enable row level security;
alter table public.graduation_photos enable row level security;
alter table public.graduation_photo_face_detections enable row level security;
alter table public.graduation_photo_matches enable row level security;
alter table public.graduation_photo_upload_tickets enable row level security;
revoke all on public.graduation_face_profiles, public.graduation_photo_batches,
  public.graduation_photos, public.graduation_photo_face_detections,
  public.graduation_photo_matches, public.graduation_photo_upload_tickets from public, anon, authenticated;

create or replace function public.is_graduation_photo_manager(_promotion_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.is_platform_admin(), false) or exists (
    select 1 from public.admins a
    where a.user_id = auth.uid()
      and a.role = 'super_admin'
      and coalesce(a.is_active, true)
      and (a.is_platform is true or a.promotion_id = _promotion_id)
  );
$$;
revoke all on function public.is_graduation_photo_manager(uuid) from public, anon, authenticated;

create or replace function public.platform_list_graduation_photo_promotions()
returns table(promotion_id uuid, promotion_number integer, promotion_name text, enabled boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  return query
    select p.id, p.number, coalesce(p.name_ar, p.slug), p.graduation_photos_enabled
    from public.promotions p order by p.number desc limit 500;
end $$;
revoke all on function public.platform_list_graduation_photo_promotions() from public, anon;
grant execute on function public.platform_list_graduation_photo_promotions() to authenticated;

create or replace function public.platform_set_graduation_photos_enabled(_promotion_id uuid, _enabled boolean)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  update public.promotions
     set graduation_photos_enabled = coalesce(_enabled, false),
         graduation_photos_enabled_at = case when coalesce(_enabled, false) then now() else null end,
         graduation_photos_enabled_by = case when coalesce(_enabled, false) then auth.uid() else null end,
         updated_at = now()
   where id = _promotion_id;
  if not found then raise exception 'PROMOTION_NOT_FOUND'; end if;
  return coalesce(_enabled, false);
end $$;
revoke all on function public.platform_set_graduation_photos_enabled(uuid, boolean) from public, anon;
grant execute on function public.platform_set_graduation_photos_enabled(uuid, boolean) to authenticated;

create or replace function public.get_my_graduation_face_profile(_promotion_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_account uuid; v_consented_at timestamptz; v_matches integer;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if not exists(select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then
    return jsonb_build_object('enabled', false, 'enrolled', false, 'matches', 0);
  end if;
  select g.id into v_account from public.graduate_accounts g
   where g.promotion_id = _promotion_id and g.user_id = auth.uid() limit 1;
  if v_account is null then raise exception 'GRADUATE_ACCOUNT_NOT_FOUND'; end if;
  select f.consented_at into v_consented_at from public.graduation_face_profiles f
   where f.promotion_id = _promotion_id and f.account_id = v_account;
  select count(*)::integer into v_matches from public.graduation_photo_matches m
   where m.promotion_id = _promotion_id and m.account_id = v_account and m.status = 'confirmed';
  return jsonb_build_object('enabled', true, 'enrolled', v_consented_at is not null,
    'consented_at', v_consented_at, 'matches', coalesce(v_matches, 0));
end $$;
revoke all on function public.get_my_graduation_face_profile(uuid) from public, anon;
grant execute on function public.get_my_graduation_face_profile(uuid) to authenticated;

create or replace function public.save_my_graduation_face_profile(_promotion_id uuid, _descriptor jsonb, _consent_version text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_account uuid; v_descriptor double precision[];
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if _consent_version is distinct from 'graduation-face-consent-v1' then raise exception 'CONSENT_VERSION_REQUIRED'; end if;
  if _descriptor is null or jsonb_typeof(_descriptor) is distinct from 'array' or jsonb_array_length(_descriptor) <> 128
     or exists(select 1 from jsonb_array_elements(_descriptor) x(value) where jsonb_typeof(x.value) <> 'number') then
    raise exception 'INVALID_FACE_TEMPLATE';
  end if;
  select array_agg((x.value #>> '{}')::double precision order by x.ordinality)
    into v_descriptor from jsonb_array_elements(_descriptor) with ordinality x(value, ordinality);
  if cardinality(v_descriptor) <> 128 or exists(select 1 from unnest(v_descriptor) x where x::text in ('NaN','Infinity','-Infinity') or x < -2 or x > 2) then
    raise exception 'INVALID_FACE_TEMPLATE';
  end if;
  if not exists(select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  select g.id into v_account from public.graduate_accounts g
   where g.promotion_id = _promotion_id and g.user_id = auth.uid() limit 1;
  if v_account is null then raise exception 'GRADUATE_ACCOUNT_NOT_FOUND'; end if;
  insert into public.graduation_face_profiles(promotion_id, account_id, descriptor, consent_version, consented_at, updated_at)
  values(_promotion_id, v_account, v_descriptor, _consent_version, now(), now())
  on conflict (promotion_id, account_id) do update
    set descriptor = excluded.descriptor, consent_version = excluded.consent_version,
        consented_at = excluded.consented_at, updated_at = now();
  return jsonb_build_object('ok', true, 'consented_at', now());
end $$;
revoke all on function public.save_my_graduation_face_profile(uuid, jsonb, text) from public, anon;
grant execute on function public.save_my_graduation_face_profile(uuid, jsonb, text) to authenticated;

create or replace function public.delete_my_graduation_face_profile(_promotion_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_account uuid; v_user uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select g.id, g.user_id into v_account, v_user from public.graduate_accounts g
   where g.promotion_id = _promotion_id and g.user_id = auth.uid() limit 1;
  if v_account is null then raise exception 'GRADUATE_ACCOUNT_NOT_FOUND'; end if;
  delete from public.graduation_photo_face_detections
   where promotion_id = _promotion_id and nearest_account_id = v_account;
  delete from public.graduation_face_profiles where promotion_id = _promotion_id and account_id = v_account;
  delete from public.graduate_notifications
   where promotion_id = _promotion_id and user_id = v_user and url like '?graduate=1&graduation-%';
  return true;
end $$;
revoke all on function public.delete_my_graduation_face_profile(uuid) from public, anon;
grant execute on function public.delete_my_graduation_face_profile(uuid) to authenticated;

create or replace function public.create_graduation_photo_batch(_promotion_id uuid, _expected_count integer)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if _expected_count is null or _expected_count < 1 or _expected_count > 500 then raise exception 'INVALID_BATCH_SIZE'; end if;
  insert into public.graduation_photo_batches(promotion_id, created_by, expected_count)
    values(_promotion_id, auth.uid(), _expected_count) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.create_graduation_photo_batch(uuid, integer) from public, anon;
grant execute on function public.create_graduation_photo_batch(uuid, integer) to authenticated;

create or replace function public.reserve_graduation_photo_upload(_promotion_id uuid, _batch_id uuid, _asset_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_batch public.graduation_photo_batches; v_ticket public.graduation_photo_upload_tickets;
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if _asset_id is null then raise exception 'INVALID_ASSET_ID'; end if;
  select * into v_batch from public.graduation_photo_batches b
    where b.id=_batch_id and b.promotion_id=_promotion_id for update;
  if not found or v_batch.status not in ('uploading','processing','partial') then raise exception 'BATCH_NOT_ACTIVE'; end if;
  select * into v_ticket from public.graduation_photo_upload_tickets t
    where t.batch_id=_batch_id and t.asset_id=_asset_id for update;
  if found then
    if v_ticket.promotion_id<>_promotion_id then raise exception 'UPLOAD_TICKET_FORBIDDEN'; end if;
    return true;
  end if;
  if (select count(*) from public.graduation_photo_upload_tickets t where t.batch_id=_batch_id and t.promotion_id=_promotion_id) >= v_batch.expected_count then
    raise exception 'BATCH_CAPACITY_REACHED';
  end if;
  insert into public.graduation_photo_upload_tickets(promotion_id,batch_id,asset_id,created_by)
    values(_promotion_id,_batch_id,_asset_id,auth.uid());
  return true;
end $$;
revoke all on function public.reserve_graduation_photo_upload(uuid, uuid, uuid) from public, anon;
grant execute on function public.reserve_graduation_photo_upload(uuid, uuid, uuid) to authenticated;

create or replace function public.record_graduation_photo(
  _promotion_id uuid, _batch_id uuid, _public_id text, _format text,
  _version bigint, _width integer, _height integer, _faces jsonb
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_batch public.graduation_photo_batches;
  v_photo public.graduation_photos;
  v_face jsonb;
  v_descriptor double precision[];
  v_profile record;
  v_face_id uuid;
  v_asset_id uuid;
  v_ticket public.graduation_photo_upload_tickets;
  v_face_index integer := 0;
  v_best_account uuid;
  v_best double precision;
  v_second double precision;
  v_distance double precision;
  v_state text;
  v_i integer;
  v_confirmed integer := 0;
  v_review integer := 0;
  v_unmatched integer := 0;
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if _public_id !~ ('^graduation_photos/' || _promotion_id::text || '/' || _batch_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then raise exception 'INVALID_CLOUDINARY_PUBLIC_ID'; end if;
  if _format is null or _format not in ('jpg','jpeg','png','webp') or _version is null or _version < 1
     or _width is null or _width not between 1 and 30000 or _height is null or _height not between 1 and 30000
     or _faces is null or jsonb_typeof(_faces) is distinct from 'array' or jsonb_array_length(_faces) > 50 then
    raise exception 'INVALID_PHOTO_METADATA';
  end if;
  select * into v_batch from public.graduation_photo_batches b
    where b.id = _batch_id and b.promotion_id = _promotion_id for update;
  if not found or v_batch.status not in ('uploading','processing','partial') then raise exception 'BATCH_NOT_ACTIVE'; end if;
  v_asset_id := split_part(_public_id, '/', 4)::uuid;
  select * into v_ticket from public.graduation_photo_upload_tickets t
    where t.promotion_id=_promotion_id and t.batch_id=_batch_id and t.asset_id=v_asset_id for update;
  if not found then raise exception 'UPLOAD_TICKET_FORBIDDEN'; end if;
  select * into v_photo from public.graduation_photos p where p.public_id = _public_id;
  if found then
    if v_photo.promotion_id <> _promotion_id or v_photo.batch_id <> _batch_id then raise exception 'CLOUDINARY_PUBLIC_ID_ALREADY_USED'; end if;
    return jsonb_build_object('ok', true, 'already_registered', true, 'photo_id', v_photo.id, 'status', v_photo.status, 'face_count', v_photo.face_count);
  end if;
  if (select count(*) from public.graduation_photos p where p.batch_id = _batch_id and p.promotion_id = _promotion_id) >= v_batch.expected_count then
    raise exception 'BATCH_CAPACITY_REACHED';
  end if;
  insert into public.graduation_photos(promotion_id, batch_id, public_id, format, version, width, height, face_count, uploaded_by)
    values(_promotion_id, _batch_id, _public_id, _format, _version, _width, _height, jsonb_array_length(_faces), auth.uid())
    returning * into v_photo;

  for v_face in select value from jsonb_array_elements(_faces) loop
    if v_face is null or jsonb_typeof(v_face) is distinct from 'array' or jsonb_array_length(v_face) <> 128
       or exists(select 1 from jsonb_array_elements(v_face) x(value) where jsonb_typeof(x.value) <> 'number') then
      raise exception 'INVALID_FACE_DESCRIPTOR';
    end if;
    select array_agg((x.value #>> '{}')::double precision order by x.ordinality)
      into v_descriptor from jsonb_array_elements(v_face) with ordinality x(value, ordinality);
    if cardinality(v_descriptor) <> 128 or exists(select 1 from unnest(v_descriptor) x where x::text in ('NaN','Infinity','-Infinity') or x < -2 or x > 2) then
      raise exception 'INVALID_FACE_DESCRIPTOR';
    end if;
    v_best := null; v_second := null; v_best_account := null;
    for v_profile in select f.account_id, f.descriptor from public.graduation_face_profiles f
      where f.promotion_id = _promotion_id loop
      v_distance := 0;
      for v_i in 1..128 loop v_distance := v_distance + power(v_descriptor[v_i] - v_profile.descriptor[v_i], 2); end loop;
      v_distance := sqrt(v_distance);
      if v_best is null or v_distance < v_best then
        v_second := v_best; v_best := v_distance; v_best_account := v_profile.account_id;
      elsif v_second is null or v_distance < v_second then v_second := v_distance;
      end if;
    end loop;
    if v_best is null or v_best > 0.62 then v_state := 'unmatched'; v_unmatched := v_unmatched + 1;
    elsif v_best <= 0.48 and (v_second is null or v_second - v_best >= 0.06) then v_state := 'confirmed'; v_confirmed := v_confirmed + 1;
    else v_state := 'review'; v_review := v_review + 1; end if;
    insert into public.graduation_photo_face_detections(promotion_id, photo_id, face_index, nearest_account_id, distance, match_state)
      values(_promotion_id, v_photo.id, v_face_index, case when v_state = 'unmatched' then null else v_best_account end, v_best, v_state)
      returning id into v_face_id;
    if v_state in ('confirmed','review') and v_best_account is not null then
      insert into public.graduation_photo_matches(promotion_id, photo_id, account_id, face_detection_id, distance, status)
        values(_promotion_id, v_photo.id, v_best_account, v_face_id, v_best, v_state)
      on conflict (photo_id, account_id) do update set
        distance = least(public.graduation_photo_matches.distance, excluded.distance),
        status = case when public.graduation_photo_matches.status = 'confirmed' then 'confirmed' else excluded.status end,
        face_detection_id = case when excluded.distance < public.graduation_photo_matches.distance then excluded.face_detection_id else public.graduation_photo_matches.face_detection_id end;
    end if;
    v_face_index := v_face_index + 1;
  end loop;
  update public.graduation_photos p set status = case
      when v_review > 0 then 'needs_review' when v_confirmed > 0 then 'matched' else 'unmatched' end
    where p.id = v_photo.id;
  update public.graduation_photo_upload_tickets t set status='registered',photo_id=v_photo.id
    where t.promotion_id=_promotion_id and t.batch_id=_batch_id and t.asset_id=v_asset_id;
  update public.graduation_photo_batches b set
      uploaded_count = (select count(*)::integer from public.graduation_photos p where p.batch_id = _batch_id),
      processed_count = (select count(*)::integer from public.graduation_photos p where p.batch_id = _batch_id),
      status = 'processing'
    where b.id = _batch_id and b.promotion_id = _promotion_id;
  return jsonb_build_object('ok', true, 'photo_id', v_photo.id, 'face_count', v_face_index,
    'confirmed_faces', v_confirmed, 'review_faces', v_review, 'unmatched_faces', v_unmatched);
end $$;
revoke all on function public.record_graduation_photo(uuid, uuid, text, text, bigint, integer, integer, jsonb) from public, anon;
grant execute on function public.record_graduation_photo(uuid, uuid, text, text, bigint, integer, integer, jsonb) to authenticated;

create or replace function public.finalize_graduation_photo_batch(_promotion_id uuid, _batch_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_batch public.graduation_photo_batches; v_uploaded integer; v_confirmed integer; v_review integer; v_notified integer;
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  select * into v_batch from public.graduation_photo_batches b where b.id = _batch_id and b.promotion_id = _promotion_id for update;
  if not found then raise exception 'BATCH_NOT_FOUND'; end if;
  select count(*)::integer into v_uploaded from public.graduation_photos p where p.batch_id = _batch_id and p.promotion_id = _promotion_id;
  select count(distinct m.photo_id)::integer into v_confirmed from public.graduation_photo_matches m join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id where m.promotion_id=_promotion_id and p.batch_id=_batch_id and m.status='confirmed';
  select count(*)::integer into v_review from public.graduation_photo_matches m join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id where m.promotion_id=_promotion_id and p.batch_id=_batch_id and m.status='review';
  update public.graduation_photo_batches set uploaded_count=v_uploaded, processed_count=v_uploaded,
    failed_count=greatest(expected_count-v_uploaded,0),
    status=case when v_uploaded >= expected_count then 'complete' else 'partial' end,
    completed_at=now()
    where id=_batch_id and promotion_id=_promotion_id returning * into v_batch;
  with photo_counts as (
    select g.user_id, count(distinct m.photo_id)::integer as photo_count
    from public.graduation_photo_matches m
    join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
    join public.graduate_accounts g on g.id=m.account_id and g.promotion_id=m.promotion_id
    where p.batch_id=_batch_id and m.promotion_id=_promotion_id and m.status='confirmed'
    group by g.user_id
  ), inserted as (
    insert into public.graduate_notifications(promotion_id,user_id,title,body,url)
    select _promotion_id, pc.user_id, 'صور تخرجك جاهزة',
      'تم العثور على ' || pc.photo_count || ' صورة تخرج مؤكدة لك. افتح مساحة الخريج لمشاهدتها.',
      '?graduate=1&graduation-batch=' || _batch_id::text
    from photo_counts pc
    where v_batch.status = 'complete'
      and not exists(select 1 from public.graduate_notifications n where n.promotion_id=_promotion_id and n.user_id=pc.user_id and n.url='?graduate=1&graduation-batch=' || _batch_id::text)
    returning user_id
  ) select count(*)::integer into v_notified from inserted;
  return jsonb_build_object('ok', true, 'batch_id', _batch_id, 'uploaded', v_uploaded,
    'expected', v_batch.expected_count, 'failed', greatest(v_batch.expected_count-v_uploaded,0),
    'confirmed_photos', v_confirmed, 'review_matches', v_review, 'notified_users', coalesce(v_notified,0), 'status', v_batch.status);
end $$;
revoke all on function public.finalize_graduation_photo_batch(uuid, uuid) from public, anon;
grant execute on function public.finalize_graduation_photo_batch(uuid, uuid) to authenticated;

create or replace function public.list_graduation_photo_batches(_promotion_id uuid, _limit integer default 10)
returns table(batch_id uuid, expected_count integer, uploaded_count integer, processed_count integer, failed_count integer, status text, created_at timestamptz, completed_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  return query select b.id,b.expected_count,b.uploaded_count,b.processed_count,b.failed_count,b.status,b.created_at,b.completed_at
    from public.graduation_photo_batches b where b.promotion_id=_promotion_id
    order by b.created_at desc limit greatest(1,least(coalesce(_limit,10),50));
end $$;
revoke all on function public.list_graduation_photo_batches(uuid, integer) from public, anon;
grant execute on function public.list_graduation_photo_batches(uuid, integer) to authenticated;

create or replace function public.get_graduation_photo_upload_state(_promotion_id uuid, _batch_id uuid)
returns table(expected_count integer, uploaded_count integer, status text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  return query select b.expected_count,b.uploaded_count,b.status from public.graduation_photo_batches b
    where b.id=_batch_id and b.promotion_id=_promotion_id;
end $$;
revoke all on function public.get_graduation_photo_upload_state(uuid, uuid) from public, anon;
grant execute on function public.get_graduation_photo_upload_state(uuid, uuid) to authenticated;

create or replace function public.list_graduation_photo_review_queue(_promotion_id uuid, _limit integer default 30)
returns table(match_id uuid, photo_id uuid, public_id text, format text, version bigint, full_name text, registration_number text, distance double precision, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then return; end if;
  return query select m.id,p.id,p.public_id,p.format,p.version,g.full_name,g.registration_number,m.distance,m.created_at
    from public.graduation_photo_matches m
    join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
    join public.graduation_photo_batches b on b.id=p.batch_id and b.promotion_id=p.promotion_id and b.status='complete'
    join public.graduate_accounts g on g.id=m.account_id and g.promotion_id=m.promotion_id
    where m.promotion_id=_promotion_id and m.status='review'
    order by m.created_at desc limit greatest(1,least(coalesce(_limit,30),100));
end $$;
revoke all on function public.list_graduation_photo_review_queue(uuid, integer) from public, anon;
grant execute on function public.list_graduation_photo_review_queue(uuid, integer) to authenticated;

create or replace function public.review_graduation_photo_match(_promotion_id uuid, _match_id uuid, _decision text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_match public.graduation_photo_matches; v_user uuid;
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if _decision is distinct from 'confirm' and _decision is distinct from 'reject' then raise exception 'INVALID_REVIEW_DECISION'; end if;
  select * into v_match from public.graduation_photo_matches m where m.id=_match_id and m.promotion_id=_promotion_id for update;
  if not found then raise exception 'PHOTO_MATCH_NOT_FOUND'; end if;
  if not exists(select 1 from public.graduation_photos p join public.graduation_photo_batches b on b.id=p.batch_id and b.promotion_id=p.promotion_id where p.id=v_match.photo_id and p.promotion_id=_promotion_id and b.status='complete') then
    raise exception 'BATCH_NOT_FINALIZED';
  end if;
  if v_match.status <> 'review' then return jsonb_build_object('ok',true,'status',v_match.status,'already_reviewed',true); end if;
  update public.graduation_photo_matches set status=case when _decision='confirm' then 'confirmed' else 'rejected' end,
    reviewed_by=auth.uid(),reviewed_at=now() where id=_match_id returning * into v_match;
  if _decision='confirm' then
    select g.user_id into v_user from public.graduate_accounts g where g.id=v_match.account_id and g.promotion_id=_promotion_id;
    insert into public.graduate_notifications(promotion_id,user_id,title,body,url)
      select _promotion_id,v_user,'تمت مراجعة صور التخرج','أُكدت مطابقة صورة تخرج لك بعد المراجعة. افتح مساحة الخريج لمشاهدتها.','?graduate=1&graduation-review='||_match_id::text
      where v_user is not null and not exists(select 1 from public.graduate_notifications n where n.promotion_id=_promotion_id and n.user_id=v_user and n.url='?graduate=1&graduation-review='||_match_id::text);
  end if;
  return jsonb_build_object('ok',true,'status',v_match.status,'match_id',_match_id);
end $$;
revoke all on function public.review_graduation_photo_match(uuid, uuid, text) from public, anon;
grant execute on function public.review_graduation_photo_match(uuid, uuid, text) to authenticated;

create or replace function public.get_my_graduation_photos(_promotion_id uuid)
returns table(photo_id uuid, public_id text, format text, version bigint, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_account uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then return; end if;
  select g.id into v_account from public.graduate_accounts g where g.promotion_id=_promotion_id and g.user_id=auth.uid() limit 1;
  if v_account is null then raise exception 'GRADUATE_ACCOUNT_NOT_FOUND'; end if;
  return query select p.id,p.public_id,p.format,p.version,p.created_at
    from public.graduation_photo_matches m
    join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
    join public.graduation_photo_batches b on b.id=p.batch_id and b.promotion_id=p.promotion_id and b.status='complete'
    where m.promotion_id=_promotion_id and m.account_id=v_account and m.status='confirmed'
    order by p.created_at desc limit 5000;
end $$;
revoke all on function public.get_my_graduation_photos(uuid) from public, anon;
grant execute on function public.get_my_graduation_photos(uuid) to authenticated;

create or replace function public.get_graduation_photo_asset(_promotion_id uuid, _photo_id uuid)
returns table(public_id text, format text, version bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_account uuid; v_is_manager boolean;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  select g.id into v_account from public.graduate_accounts g
    where g.promotion_id=_promotion_id and g.user_id=auth.uid() limit 1;
  v_is_manager := public.is_graduation_photo_manager(_promotion_id);
  if not v_is_manager and (v_account is null or not exists(
    select 1 from public.graduation_photo_matches m
    join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
    join public.graduation_photo_batches b on b.id=p.batch_id and b.promotion_id=p.promotion_id and b.status='complete'
    where m.promotion_id=_promotion_id and m.photo_id=_photo_id
      and m.account_id=v_account and m.status='confirmed'
  )) then raise exception 'PHOTO_ACCESS_FORBIDDEN'; end if;
  return query select p.public_id,p.format,p.version from public.graduation_photos p
    where p.id=_photo_id and p.promotion_id=_promotion_id;
end $$;
revoke all on function public.get_graduation_photo_asset(uuid, uuid) from public, anon;
grant execute on function public.get_graduation_photo_asset(uuid, uuid) to authenticated;

create or replace function public.get_graduation_photo_delivery_targets(
  _promotion_id uuid, _batch_id uuid default null, _match_id uuid default null
)
returns table(user_id uuid, photo_count integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if (_batch_id is null) = (_match_id is null) then raise exception 'INVALID_TARGET_SCOPE'; end if;
  if _batch_id is not null then
    if not exists(select 1 from public.graduation_photo_batches b where b.id=_batch_id and b.promotion_id=_promotion_id and b.status='complete' and b.completed_at is not null) then
      raise exception 'BATCH_NOT_FINALIZED';
    end if;
    return query select g.user_id,count(distinct m.photo_id)::integer
      from public.graduation_photo_matches m
      join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
      join public.graduate_accounts g on g.id=m.account_id and g.promotion_id=m.promotion_id
      where m.promotion_id=_promotion_id and p.batch_id=_batch_id and m.status='confirmed'
      group by g.user_id;
  else
    return query select g.user_id,1 from public.graduation_photo_matches m
      join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
      join public.graduation_photo_batches b on b.id=p.batch_id and b.promotion_id=p.promotion_id and b.status='complete'
      join public.graduate_accounts g on g.id=m.account_id and g.promotion_id=m.promotion_id
      where m.id=_match_id and m.promotion_id=_promotion_id and m.status='confirmed';
  end if;
end $$;
revoke all on function public.get_graduation_photo_delivery_targets(uuid, uuid, uuid) from public, anon;
grant execute on function public.get_graduation_photo_delivery_targets(uuid, uuid, uuid) to authenticated;

commit;
