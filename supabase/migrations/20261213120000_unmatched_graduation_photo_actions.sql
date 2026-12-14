alter table public.promotions
  add column if not exists photo_unmatched_head_enabled boolean not null default false,
  add column if not exists photo_unmatched_uploader_enabled boolean not null default false;

create or replace function public.can_manage_unmatched_graduation_photos(_promotion_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and (
    public.is_platform_admin()
    or exists (
      select 1 from public.admins a join public.promotions p on p.id = a.promotion_id
      where a.user_id = auth.uid() and a.role = 'super_admin' and coalesce(a.is_active, true)
        and a.is_platform is not true and a.promotion_id = _promotion_id and p.photo_unmatched_head_enabled
    )
    or exists (
      select 1 from public.graduation_photo_uploaders u join public.promotions p on p.id = u.promotion_id
      where u.promotion_id = _promotion_id and u.user_id = auth.uid() and u.is_active and p.photo_unmatched_uploader_enabled
    )
  );
$$;
revoke all on function public.can_manage_unmatched_graduation_photos(uuid) from public, anon;
grant execute on function public.can_manage_unmatched_graduation_photos(uuid) to authenticated;

create or replace function public.platform_set_photo_unmatched_permissions(_promotion_id uuid, _head boolean, _uploader boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  update public.promotions
     set photo_unmatched_head_enabled = coalesce(_head, photo_unmatched_head_enabled),
         photo_unmatched_uploader_enabled = coalesce(_uploader, photo_unmatched_uploader_enabled),
         updated_at = now()
   where id = _promotion_id;
  if not found then raise exception 'PROMOTION_NOT_FOUND'; end if;
end $$;
revoke all on function public.platform_set_photo_unmatched_permissions(uuid, boolean, boolean) from public, anon;
grant execute on function public.platform_set_photo_unmatched_permissions(uuid, boolean, boolean) to authenticated;

create or replace function public.list_unmatched_graduation_photos(_promotion_id uuid, _limit integer default 24)
returns table(photo_id uuid, batch_id uuid, face_count integer, created_at timestamptz, total_count bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_manage_unmatched_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  return query
    select p.id, p.batch_id, p.face_count, p.created_at, count(*) over ()
    from public.graduation_photos p
    where p.promotion_id = _promotion_id and p.status = 'unmatched'
      and p.cloudinary_deletion_status in ('not_eligible', 'failed')
      and not exists (select 1 from public.graduation_photo_matches m where m.photo_id = p.id and m.promotion_id = p.promotion_id and m.status in ('confirmed', 'review'))
    order by p.created_at desc
    limit greatest(1, least(coalesce(_limit, 24), 60));
end $$;
revoke all on function public.list_unmatched_graduation_photos(uuid, integer) from public, anon;
grant execute on function public.list_unmatched_graduation_photos(uuid, integer) to authenticated;

create or replace function public.assign_unmatched_graduation_photo(_promotion_id uuid, _photo_id uuid, _registration text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_photo public.graduation_photos; v_acc record; v_det uuid; v_match uuid; v_n integer;
begin
  if auth.uid() is null or not public.can_manage_unmatched_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from public.promotions p where p.id = _promotion_id and p.graduation_photos_enabled) then raise exception 'GRADUATION_PHOTOS_DISABLED'; end if;
  select * into v_photo from public.graduation_photos p where p.id = _photo_id and p.promotion_id = _promotion_id for update;
  if not found then raise exception 'PHOTO_NOT_FOUND'; end if;
  if v_photo.status <> 'unmatched' or v_photo.cloudinary_deletion_status not in ('not_eligible', 'failed') then raise exception 'PHOTO_NOT_ELIGIBLE'; end if;
  if not exists (select 1 from public.graduation_photo_batches b where b.id = v_photo.batch_id and b.promotion_id = _promotion_id and b.status = 'complete') then raise exception 'BATCH_NOT_FINALIZED'; end if;
  select count(*) into v_n from public.graduate_accounts g where g.promotion_id = _promotion_id and upper(btrim(g.registration_number)) = upper(btrim(coalesce(_registration, '')));
  if v_n <> 1 then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  select g.id, g.user_id into v_acc from public.graduate_accounts g where g.promotion_id = _promotion_id and upper(btrim(g.registration_number)) = upper(btrim(_registration));
  select d.id into v_det from public.graduation_photo_face_detections d where d.photo_id = _photo_id and d.promotion_id = _promotion_id order by d.face_index limit 1;
  if v_det is null then
    insert into public.graduation_photo_face_detections(promotion_id, photo_id, face_index, nearest_account_id, distance, match_state)
      values (_promotion_id, _photo_id, 0, v_acc.id, 0, 'confirmed') returning id into v_det;
  else
    update public.graduation_photo_face_detections set nearest_account_id = v_acc.id, match_state = 'confirmed', distance = 0 where id = v_det;
  end if;
  insert into public.graduation_photo_matches(promotion_id, photo_id, account_id, face_detection_id, distance, status, reviewed_by, reviewed_at)
    values (_promotion_id, _photo_id, v_acc.id, v_det, 0, 'confirmed', auth.uid(), now())
  on conflict (photo_id, account_id) do update set status = 'confirmed', reviewed_by = auth.uid(), reviewed_at = now()
  returning id into v_match;
  update public.graduation_photos set status = 'matched' where id = _photo_id;
  insert into public.graduate_notifications(promotion_id, user_id, title, body, url)
    select _promotion_id, v_acc.user_id, 'صورة تخرج جديدة لك', 'أُضيفت إلى ألبومك صورة تخرج جديدة. افتح مساحة الخريج لمشاهدتها.', '?graduate=1&graduation-review=' || v_match::text
    where v_acc.user_id is not null;
  return jsonb_build_object('ok', true, 'match_id', v_match, 'user_id', v_acc.user_id);
end $$;
revoke all on function public.assign_unmatched_graduation_photo(uuid, uuid, text) from public, anon;
grant execute on function public.assign_unmatched_graduation_photo(uuid, uuid, text) to authenticated;

create or replace function public.begin_unmatched_photo_deletion(_promotion_id uuid, _photo_id uuid)
returns table(public_id text, format text, batch_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.graduation_photos;
begin
  if auth.uid() is null or not public.can_manage_unmatched_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.graduation_photos p where p.id = _photo_id and p.promotion_id = _promotion_id for update;
  if not found then raise exception 'PHOTO_NOT_FOUND'; end if;
  if v.status <> 'unmatched' or v.cloudinary_deletion_status not in ('not_eligible', 'failed')
     or exists (select 1 from public.graduation_photo_matches m where m.photo_id = v.id and m.promotion_id = _promotion_id and m.status in ('confirmed', 'review')) then
    raise exception 'PHOTO_NOT_ELIGIBLE';
  end if;
  update public.graduation_photos set cloudinary_deletion_status = 'processing', cloudinary_deletion_attempts = cloudinary_deletion_attempts + 1, cloudinary_deletion_updated_at = now() where id = v.id;
  insert into public.graduation_photo_deletion_events(promotion_id, batch_id, photo_id, actor_id, outcome) values (_promotion_id, v.batch_id, v.id, auth.uid(), 'started');
  return query select v.public_id, v.format, v.batch_id;
end $$;
revoke all on function public.begin_unmatched_photo_deletion(uuid, uuid) from public, anon;
grant execute on function public.begin_unmatched_photo_deletion(uuid, uuid) to authenticated;

create or replace function public.finish_unmatched_photo_deletion(_promotion_id uuid, _photo_id uuid, _succeeded boolean, _provider_result text default null, _failure_code text default null)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.graduation_photos;
begin
  if auth.uid() is null or not public.can_manage_unmatched_graduation_photos(_promotion_id) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.graduation_photos p where p.id = _photo_id and p.promotion_id = _promotion_id for update;
  if not found or v.cloudinary_deletion_status <> 'processing' then raise exception 'PHOTO_NOT_ELIGIBLE_OR_NOT_CLAIMED'; end if;
  update public.graduation_photos set cloudinary_deletion_status = case when _succeeded then 'deleted' else 'failed' end, cloudinary_deletion_updated_at = now() where id = v.id;
  insert into public.graduation_photo_deletion_events(promotion_id, batch_id, photo_id, actor_id, outcome, provider_result, failure_code)
    values (_promotion_id, v.batch_id, v.id, auth.uid(),
            case when _succeeded then case when _provider_result = 'not found' then 'not_found' else 'succeeded' end else 'failed' end,
            case when _succeeded then left(_provider_result, 32) end,
            case when _succeeded then null else coalesce(nullif(_failure_code, ''), 'CLOUDINARY_DELETE_FAILED') end);
  return true;
end $$;
revoke all on function public.finish_unmatched_photo_deletion(uuid, uuid, boolean, text, text) from public, anon;
grant execute on function public.finish_unmatched_photo_deletion(uuid, uuid, boolean, text, text) to authenticated;

-- من يملك الصلاحية يرى صور «بلا تطابق» فقط، ويستطيع إرسال إشعار الصورة المسندة
do $$
declare d text; d2 text;
begin
  select pg_get_functiondef('public.get_graduation_photo_asset(uuid,uuid)'::regprocedure) into d;
  d2 := replace(d, 'v_is_manager := public.is_graduation_photo_manager(_promotion_id);',
    'v_is_manager := public.is_graduation_photo_manager(_promotion_id) or (public.can_manage_unmatched_graduation_photos(_promotion_id) and exists(select 1 from public.graduation_photos up where up.id=_photo_id and up.promotion_id=_promotion_id and up.status=''unmatched''));');
  if d2 = d then raise exception 'ASSET_PATTERN_NOT_FOUND'; end if;
  execute d2;
  select pg_get_functiondef('public.get_graduation_photo_delivery_targets(uuid,uuid,uuid)'::regprocedure) into d;
  d2 := replace(d, 'if not public.is_graduation_photo_manager(_promotion_id) then raise exception ''FORBIDDEN''; end if;
    return query select g.user_id,1',
    'if not (public.is_graduation_photo_manager(_promotion_id) or public.can_manage_unmatched_graduation_photos(_promotion_id)) then raise exception ''FORBIDDEN''; end if;
    return query select g.user_id,1');
  if d2 = d then raise exception 'TARGETS_PATTERN_NOT_FOUND'; end if;
  execute d2;
end $$;
