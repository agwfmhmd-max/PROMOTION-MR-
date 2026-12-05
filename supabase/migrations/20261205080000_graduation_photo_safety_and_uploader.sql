begin;

-- Dedicated permission table: intentionally separate from promotion_staff so an album
-- uploader cannot inherit finance, event, account-management, or general staff access.
create table if not exists public.graduation_photo_uploaders (
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  assigned_by uuid references auth.users(id) on delete set null,
  is_active boolean not null default true,
  assigned_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (promotion_id, user_id)
);
create unique index if not exists graduation_photo_one_active_uploader_per_promotion
  on public.graduation_photo_uploaders(promotion_id) where is_active;
alter table public.graduation_photo_uploaders enable row level security;
revoke all on public.graduation_photo_uploaders from public, anon, authenticated;

alter table public.graduation_photos
  add column if not exists cloudinary_deletion_status text not null default 'not_eligible',
  add column if not exists cloudinary_deletion_attempts integer not null default 0,
  add column if not exists cloudinary_deletion_updated_at timestamptz;
do $$ begin
  alter table public.graduation_photos
    add constraint graduation_photos_cloudinary_deletion_status_check
    check (cloudinary_deletion_status in ('not_eligible','pending','processing','deleted','failed'));
exception when duplicate_object then null;
end $$;

create table if not exists public.graduation_photo_deletion_events (
  id bigint generated always as identity primary key,
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  batch_id uuid not null,
  photo_id uuid not null,
  actor_id uuid references auth.users(id) on delete set null,
  outcome text not null check (outcome in ('started','succeeded','not_found','failed')),
  provider_result text,
  failure_code text,
  created_at timestamptz not null default now(),
  constraint graduation_photo_deletion_event_batch_fkey
    foreign key (batch_id, promotion_id)
    references public.graduation_photo_batches(id, promotion_id) on delete cascade,
  constraint graduation_photo_deletion_event_photo_fkey
    foreign key (photo_id, promotion_id)
    references public.graduation_photos(id, promotion_id) on delete cascade,
  check (provider_result is null or length(provider_result) <= 32),
  check (failure_code is null or failure_code ~ '^CLOUDINARY_[A-Z_]{1,48}$')
);
create index if not exists graduation_photo_deletion_events_batch_created_idx
  on public.graduation_photo_deletion_events(promotion_id, batch_id, created_at desc);
alter table public.graduation_photo_deletion_events enable row level security;
revoke all on public.graduation_photo_deletion_events from public, anon, authenticated;

create or replace function public.can_upload_graduation_photos(_promotion_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.admins a
    where a.user_id = auth.uid() and a.role = 'super_admin'
      and coalesce(a.is_active, true) and a.is_platform is not true
      and a.promotion_id = _promotion_id
  ) or exists (
    select 1 from public.graduation_photo_uploaders u
    where u.promotion_id = _promotion_id and u.user_id = auth.uid() and u.is_active
  );
$$;
revoke all on function public.can_upload_graduation_photos(uuid) from public, anon;
grant execute on function public.can_upload_graduation_photos(uuid) to authenticated;

create or replace function public.assign_graduation_photo_uploader(_promotion_id uuid, _email text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid; v_id uuid;
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if _email is null or length(btrim(_email)) not between 3 and 254 or position('@' in btrim(_email)) < 2 then
    raise exception 'INVALID_EMAIL';
  end if;
  perform 1 from public.promotions p where p.id = _promotion_id for update;
  if not found then raise exception 'PROMOTION_NOT_FOUND'; end if;
  select u.id into v_user from auth.users u where lower(u.email) = lower(btrim(_email)) limit 1;
  if v_user is null then raise exception 'USER_NOT_FOUND'; end if;
  update public.graduation_photo_uploaders
    set is_active = false, updated_at = now()
    where promotion_id = _promotion_id and is_active;
  insert into public.graduation_photo_uploaders(promotion_id,user_id,assigned_by,is_active,assigned_at,updated_at)
    values(_promotion_id,v_user,auth.uid(),true,now(),now())
  on conflict (promotion_id,user_id) do update
    set assigned_by = excluded.assigned_by, is_active = true,
        assigned_at = now(), updated_at = now()
  returning user_id into v_id;
  return v_id;
end $$;
revoke all on function public.assign_graduation_photo_uploader(uuid,text) from public, anon;
grant execute on function public.assign_graduation_photo_uploader(uuid,text) to authenticated;

create or replace function public.list_graduation_photo_uploaders(_promotion_id uuid)
returns table(user_id uuid,email text,full_name text,is_active boolean,assigned_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  return query
    select u.id,u.email::text,
      coalesce(nullif(u.raw_user_meta_data->>'full_name',''),nullif(u.raw_user_meta_data->>'name',''),u.email)::text,
      p.is_active,p.assigned_at
    from public.graduation_photo_uploaders p
    join auth.users u on u.id = p.user_id
    where p.promotion_id = _promotion_id
    order by p.is_active desc,p.assigned_at desc
    limit 20;
end $$;
revoke all on function public.list_graduation_photo_uploaders(uuid) from public, anon;
grant execute on function public.list_graduation_photo_uploaders(uuid) to authenticated;

create or replace function public.remove_graduation_photo_uploader(_promotion_id uuid, _user_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  update public.graduation_photo_uploaders
    set is_active = false, updated_at = now()
    where promotion_id = _promotion_id and user_id = _user_id and is_active;
  if not found then raise exception 'UPLOADER_NOT_FOUND'; end if;
  return true;
end $$;
revoke all on function public.remove_graduation_photo_uploader(uuid,uuid) from public, anon;
grant execute on function public.remove_graduation_photo_uploader(uuid,uuid) to authenticated;

create or replace function public.create_graduation_photo_batch(_promotion_id uuid, _expected_count integer)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if _expected_count is null or _expected_count < 1 or _expected_count > 500 then raise exception 'INVALID_BATCH_SIZE'; end if;
  insert into public.graduation_photo_batches(promotion_id, created_by, expected_count)
    values(_promotion_id, auth.uid(), _expected_count) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.create_graduation_photo_batch(uuid,integer) from public, anon;
grant execute on function public.create_graduation_photo_batch(uuid,integer) to authenticated;

create or replace function public.reserve_graduation_photo_upload(_promotion_id uuid, _batch_id uuid, _asset_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_batch public.graduation_photo_batches; v_ticket public.graduation_photo_upload_tickets;
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if _asset_id is null then raise exception 'INVALID_ASSET_ID'; end if;
  select * into v_batch from public.graduation_photo_batches b
    where b.id=_batch_id and b.promotion_id=_promotion_id for update;
  if not found or v_batch.status not in ('uploading','processing','partial') then raise exception 'BATCH_NOT_ACTIVE'; end if;
  if not public.is_graduation_photo_manager(_promotion_id) and v_batch.created_by <> auth.uid() then raise exception 'BATCH_NOT_OWNED'; end if;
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
revoke all on function public.reserve_graduation_photo_upload(uuid,uuid,uuid) from public, anon;
grant execute on function public.reserve_graduation_photo_upload(uuid,uuid,uuid) to authenticated;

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
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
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
  if not public.is_graduation_photo_manager(_promotion_id) and v_batch.created_by <> auth.uid() then raise exception 'BATCH_NOT_OWNED'; end if;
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
    -- Conservative policy: never auto-confirm if only one enrolled profile is available.
    -- The numerical thresholds are operational thresholds, not a claimed accuracy rate.
    if v_best is null or v_best > 0.62 then v_state := 'unmatched'; v_unmatched := v_unmatched + 1;
    elsif v_best <= 0.42 and v_second is not null and v_second - v_best >= 0.10 then v_state := 'confirmed'; v_confirmed := v_confirmed + 1;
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
revoke all on function public.record_graduation_photo(uuid,uuid,text,text,bigint,integer,integer,jsonb) from public, anon;
grant execute on function public.record_graduation_photo(uuid,uuid,text,text,bigint,integer,integer,jsonb) to authenticated;

create or replace function public.finalize_graduation_photo_batch(_promotion_id uuid, _batch_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_batch public.graduation_photo_batches;
  v_uploaded integer;
  v_confirmed integer;
  v_review integer;
  v_notified integer;
  v_queued integer := 0;
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  select * into v_batch from public.graduation_photo_batches b where b.id = _batch_id and b.promotion_id = _promotion_id for update;
  if not found then raise exception 'BATCH_NOT_FOUND'; end if;
  if not public.is_graduation_photo_manager(_promotion_id) and v_batch.created_by <> auth.uid() then raise exception 'BATCH_NOT_OWNED'; end if;
  select count(*)::integer into v_uploaded from public.graduation_photos p where p.batch_id = _batch_id and p.promotion_id = _promotion_id;
  select count(distinct m.photo_id)::integer into v_confirmed from public.graduation_photo_matches m join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id where m.promotion_id=_promotion_id and p.batch_id=_batch_id and m.status='confirmed';
  select count(*)::integer into v_review from public.graduation_photo_matches m join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id where m.promotion_id=_promotion_id and p.batch_id=_batch_id and m.status='review';
  update public.graduation_photo_batches set uploaded_count=v_uploaded, processed_count=v_uploaded,
    failed_count=greatest(expected_count-v_uploaded,0),
    status=case when v_uploaded >= expected_count then 'complete' else 'partial' end,
    completed_at=now()
    where id=_batch_id and promotion_id=_promotion_id returning * into v_batch;

  -- Only queue photos from a complete batch when the promotion has enrolled profiles
  -- and at least one other photo in this same batch has an independently confirmed face.
  -- Any confirmed or review state on this photo blocks deletion. Partial/old batches are untouched.
  if v_batch.status = 'complete'
     and exists(select 1 from public.graduation_face_profiles f where f.promotion_id=_promotion_id)
     and exists(select 1 from public.graduation_photo_matches m join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
                where p.batch_id=_batch_id and m.promotion_id=_promotion_id and m.status='confirmed') then
    update public.graduation_photos p set cloudinary_deletion_status='pending', cloudinary_deletion_updated_at=now()
    where p.promotion_id=_promotion_id and p.batch_id=_batch_id and p.status='unmatched'
      and p.cloudinary_deletion_status='not_eligible'
      and not exists(select 1 from public.graduation_photo_matches m where m.promotion_id=_promotion_id and m.photo_id=p.id and m.status in ('confirmed','review'))
      and not exists(select 1 from public.graduation_photo_face_detections d where d.promotion_id=_promotion_id and d.photo_id=p.id and d.match_state in ('confirmed','review'));
    get diagnostics v_queued = row_count;
  end if;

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
    'confirmed_photos', v_confirmed, 'review_matches', v_review, 'notified_users', coalesce(v_notified,0),
    'queued_for_deletion', coalesce(v_queued,0), 'status', v_batch.status);
end $$;
revoke all on function public.finalize_graduation_photo_batch(uuid,uuid) from public, anon;
grant execute on function public.finalize_graduation_photo_batch(uuid,uuid) to authenticated;

create or replace function public.list_graduation_photo_batches(_promotion_id uuid, _limit integer default 10)
returns table(batch_id uuid, expected_count integer, uploaded_count integer, processed_count integer, failed_count integer, status text, created_at timestamptz, completed_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  return query select b.id,b.expected_count,b.uploaded_count,b.processed_count,b.failed_count,b.status,b.created_at,b.completed_at
    from public.graduation_photo_batches b where b.promotion_id=_promotion_id
      and (public.is_graduation_photo_manager(_promotion_id) or b.created_by=auth.uid())
    order by b.created_at desc limit greatest(1,least(coalesce(_limit,10),50));
end $$;
revoke all on function public.list_graduation_photo_batches(uuid,integer) from public, anon;
grant execute on function public.list_graduation_photo_batches(uuid,integer) to authenticated;

create or replace function public.get_graduation_photo_upload_state(_promotion_id uuid, _batch_id uuid)
returns table(expected_count integer, uploaded_count integer, status text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  return query select b.expected_count,b.uploaded_count,b.status from public.graduation_photo_batches b
    where b.id=_batch_id and b.promotion_id=_promotion_id
      and (public.is_graduation_photo_manager(_promotion_id) or b.created_by=auth.uid());
end $$;
revoke all on function public.get_graduation_photo_upload_state(uuid,uuid) from public, anon;
grant execute on function public.get_graduation_photo_upload_state(uuid,uuid) to authenticated;

create or replace function public.get_graduation_photo_delivery_targets(
  _promotion_id uuid, _batch_id uuid default null, _match_id uuid default null
)
returns table(user_id uuid, photo_count integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  if (_batch_id is null) = (_match_id is null) then raise exception 'INVALID_TARGET_SCOPE'; end if;
  if _batch_id is not null then
    if not public.is_graduation_photo_manager(_promotion_id)
       and (not public.can_upload_graduation_photos(_promotion_id)
            or not exists(select 1 from public.graduation_photo_batches b where b.id=_batch_id and b.promotion_id=_promotion_id and b.created_by=auth.uid())) then
      raise exception 'FORBIDDEN';
    end if;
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
    if not public.is_graduation_photo_manager(_promotion_id) then raise exception 'FORBIDDEN'; end if;
    return query select g.user_id,1 from public.graduation_photo_matches m
      join public.graduation_photos p on p.id=m.photo_id and p.promotion_id=m.promotion_id
      join public.graduation_photo_batches b on b.id=p.batch_id and b.promotion_id=p.promotion_id and b.status='complete'
      join public.graduate_accounts g on g.id=m.account_id and g.promotion_id=m.promotion_id
      where m.id=_match_id and m.promotion_id=_promotion_id and m.status='confirmed';
  end if;
end $$;
revoke all on function public.get_graduation_photo_delivery_targets(uuid,uuid,uuid) from public, anon;
grant execute on function public.get_graduation_photo_delivery_targets(uuid,uuid,uuid) to authenticated;

create or replace function public.claim_graduation_photo_deletions(_promotion_id uuid, _batch_id uuid, _limit integer default 25)
returns table(photo_id uuid, public_id text, format text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_batch public.graduation_photo_batches;
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  select * into v_batch from public.graduation_photo_batches b where b.id=_batch_id and b.promotion_id=_promotion_id for update;
  if not found or v_batch.status <> 'complete' or v_batch.completed_at is null then raise exception 'BATCH_NOT_FINALIZED'; end if;
  if not public.is_graduation_photo_manager(_promotion_id) and v_batch.created_by <> auth.uid() then raise exception 'BATCH_NOT_OWNED'; end if;
  return query
  with claimable as (
    select p.id from public.graduation_photos p
    where p.promotion_id=_promotion_id and p.batch_id=_batch_id
      and (p.cloudinary_deletion_status in ('pending','failed')
           or (p.cloudinary_deletion_status='processing' and p.cloudinary_deletion_updated_at < now() - interval '15 minutes'))
      and p.cloudinary_deletion_attempts < 1000
      and p.status='unmatched'
      and p.public_id ~ ('^graduation_photos/' || _promotion_id::text || '/' || _batch_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
      and not exists(select 1 from public.graduation_photo_matches m where m.promotion_id=_promotion_id and m.photo_id=p.id and m.status in ('confirmed','review'))
      and not exists(select 1 from public.graduation_photo_face_detections d where d.promotion_id=_promotion_id and d.photo_id=p.id and d.match_state in ('confirmed','review'))
    order by p.created_at,p.id
    limit greatest(1,least(coalesce(_limit,25),50))
    for update skip locked
  ), claimed as (
    update public.graduation_photos p
       set cloudinary_deletion_status='processing',
           cloudinary_deletion_attempts=p.cloudinary_deletion_attempts+1,
           cloudinary_deletion_updated_at=now()
      from claimable c
     where p.id=c.id
    returning p.id,p.promotion_id,p.batch_id,p.public_id,p.format
  ), logged as (
    insert into public.graduation_photo_deletion_events(promotion_id,batch_id,photo_id,actor_id,outcome)
    select c.promotion_id,c.batch_id,c.id,auth.uid(),'started' from claimed c
    returning photo_id
  )
  select c.id,c.public_id,c.format from claimed c join logged l on l.photo_id=c.id;
end $$;
revoke all on function public.claim_graduation_photo_deletions(uuid,uuid,integer) from public, anon;
grant execute on function public.claim_graduation_photo_deletions(uuid,uuid,integer) to authenticated;

create or replace function public.get_graduation_photo_deletion_state(_promotion_id uuid, _batch_id uuid)
returns table(pending bigint, processing bigint, failed bigint, deleted bigint, not_eligible bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_batch public.graduation_photo_batches;
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from public.promotions p where p.id=_promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  select * into v_batch from public.graduation_photo_batches b where b.id=_batch_id and b.promotion_id=_promotion_id;
  if not found or v_batch.status <> 'complete' or v_batch.completed_at is null then raise exception 'BATCH_NOT_FINALIZED'; end if;
  if not public.is_graduation_photo_manager(_promotion_id) and v_batch.created_by <> auth.uid() then raise exception 'BATCH_NOT_OWNED'; end if;
  return query select
    count(*) filter(where p.cloudinary_deletion_status='pending'),
    count(*) filter(where p.cloudinary_deletion_status='processing'),
    count(*) filter(where p.cloudinary_deletion_status='failed'),
    count(*) filter(where p.cloudinary_deletion_status='deleted'),
    count(*) filter(where p.cloudinary_deletion_status='not_eligible')
  from public.graduation_photos p where p.promotion_id=_promotion_id and p.batch_id=_batch_id;
end $$;
revoke all on function public.get_graduation_photo_deletion_state(uuid,uuid) from public, anon;
grant execute on function public.get_graduation_photo_deletion_state(uuid,uuid) to authenticated;

create or replace function public.finish_graduation_photo_deletion(
  _promotion_id uuid, _batch_id uuid, _photo_id uuid,
  _succeeded boolean, _provider_result text default null, _failure_code text default null
)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_batch public.graduation_photo_batches; v_status text; v_failure text;
begin
  if auth.uid() is null or not public.can_upload_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  select * into v_batch from public.graduation_photo_batches b where b.id=_batch_id and b.promotion_id=_promotion_id;
  if not found or v_batch.status <> 'complete' then raise exception 'BATCH_NOT_FINALIZED'; end if;
  if not public.is_graduation_photo_manager(_promotion_id) and v_batch.created_by <> auth.uid() then raise exception 'BATCH_NOT_OWNED'; end if;
  if _succeeded is true then
    if _provider_result not in ('ok','not found') then raise exception 'INVALID_DELETE_RESULT'; end if;
    v_status := case when _provider_result='not found' then 'not_found' else 'succeeded' end;
    v_failure := null;
  else
    if _failure_code is null or _failure_code !~ '^CLOUDINARY_[A-Z_]{1,48}$' then raise exception 'INVALID_DELETE_ERROR'; end if;
    v_status := 'failed'; v_failure := _failure_code;
  end if;
  update public.graduation_photos p
     set cloudinary_deletion_status=case when _succeeded then 'deleted' else 'failed' end,
         cloudinary_deletion_updated_at=now()
   where p.id=_photo_id and p.promotion_id=_promotion_id and p.batch_id=_batch_id
     and p.status='unmatched' and p.cloudinary_deletion_status='processing'
     and not exists(select 1 from public.graduation_photo_matches m where m.promotion_id=_promotion_id and m.photo_id=p.id and m.status in ('confirmed','review'))
     and not exists(select 1 from public.graduation_photo_face_detections d where d.promotion_id=_promotion_id and d.photo_id=p.id and d.match_state in ('confirmed','review'));
  if not found then raise exception 'PHOTO_NOT_ELIGIBLE_OR_NOT_CLAIMED'; end if;
  insert into public.graduation_photo_deletion_events(promotion_id,batch_id,photo_id,actor_id,outcome,provider_result,failure_code)
  values(_promotion_id,_batch_id,_photo_id,auth.uid(),v_status,_provider_result,v_failure);
  return true;
end $$;
revoke all on function public.finish_graduation_photo_deletion(uuid,uuid,uuid,boolean,text,text) from public, anon;
grant execute on function public.finish_graduation_photo_deletion(uuid,uuid,uuid,boolean,text,text) to authenticated;

commit;
