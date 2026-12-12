-- ============================================================================
-- 20261211120000 — إصلاح عزل الإشعارات بين الدفعات + إخفاء الفئات من الخادم
--                  + نظام استعادة كلمة مرور الخريج (موافقة المشرف الرئيسي / رمز بريد)
-- تراكمي وآمن للتنفيذ المتكرر. لا يحذف بيانات المستخدمين (يزيل فقط اشتراكات أجهزة مكررة بين الدفعات).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- A) الإشعارات: جهاز واحد = دفعة واحدة (عدا المشرف العام)
-- ---------------------------------------------------------------------------

-- A1) تنظيف: الجهاز (endpoint) المسجَّل في أكثر من دفعة يبقى في دفعة واحدة (صاحب حساب أولاً ثم الأحدث)
with multi as (
  select endpoint from public.push_subscriptions group by endpoint having count(distinct promotion_id) > 1
), ranked as (
  select s.id,
         row_number() over (
           partition by s.endpoint
           order by (s.user_id is not null) desc, coalesce(s.updated_at, s.created_at) desc nulls last, s.created_at desc nulls last
         ) rn
  from public.push_subscriptions s
  join multi m on m.endpoint = s.endpoint
  where not exists (
    select 1 from public.admins a
    where a.user_id = s.user_id and a.is_platform and coalesce(a.is_active, true)
  )
)
delete from public.push_subscriptions s using ranked r where s.id = r.id and r.rn > 1;

-- A2) هل المستخدم ينتمي فعلاً إلى هذه الدفعة؟ (خريج / مسؤول / طاقم / مشرف عام)
create or replace function public.push_user_in_promotion(_user_id uuid, _promotion_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select _user_id is not null and (
    exists (select 1 from public.graduate_accounts g where g.user_id = _user_id and g.promotion_id = _promotion_id)
    or exists (select 1 from public.admins a where a.user_id = _user_id and coalesce(a.is_active, true) and (a.is_platform or a.promotion_id = _promotion_id))
    or exists (select 1 from public.promotion_staff ps where ps.user_id = _user_id and ps.promotion_id = _promotion_id and ps.is_active)
  );
$$;
revoke all on function public.push_user_in_promotion(uuid, uuid) from public, anon, authenticated;
grant execute on function public.push_user_in_promotion(uuid, uuid) to service_role;

-- A3) تفعيل صريح من المستخدم: يربط الجهاز بهذه الدفعة فقط ويفصله عن أي دفعة أخرى
create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text,
  p_device_id text default null, p_user_agent text default null, p_lang text default 'ar',
  p_promo uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_promo uuid; v_uid uuid := auth.uid();
begin
  if p_endpoint is null or p_p256dh is null or p_auth is null then
    raise exception 'endpoint/p256dh/auth are required';
  end if;
  v_promo := public.current_promotion_id();
  if v_promo is null then raise exception 'promotion scope required'; end if;

  -- عزل صارم: الجهاز لا يستقبل إلا إشعارات آخر دفعة فعّله فيها (المشرف العام مستثنى لأنه يدير عدة دفعات)
  if not (v_uid is not null and public.is_platform_admin()) then
    delete from public.push_subscriptions s where s.endpoint = p_endpoint and s.promotion_id <> v_promo;
  end if;

  insert into public.push_subscriptions
    (endpoint, p256dh, auth, device_id, user_agent, lang, is_active, user_id, promotion_id, updated_at)
  values
    (p_endpoint, p_p256dh, p_auth, p_device_id, left(coalesce(p_user_agent, ''), 300),
     coalesce(p_lang, 'ar'), true, v_uid, v_promo, now())
  on conflict (promotion_id, endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth,
        device_id = coalesce(excluded.device_id, public.push_subscriptions.device_id),
        user_agent = coalesce(excluded.user_agent, public.push_subscriptions.user_agent),
        lang = coalesce(excluded.lang, public.push_subscriptions.lang),
        is_active = true,
        user_id = coalesce(excluded.user_id, public.push_subscriptions.user_id),
        updated_at = now()
  returning id into v_id;
  return v_id;
end $$;

-- A4) تجديد صامت (عند فتح الموقع/تسجيل الدخول): يحدّث اشتراكاً موجوداً لهذه الدفعة فقط، ولا ينشئ اشتراكاً جديداً أبداً
create or replace function public.refresh_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text,
  p_device_id text default null, p_user_agent text default null, p_lang text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_promo uuid := public.current_promotion_id(); v_n integer;
begin
  if p_endpoint is null or v_promo is null then return false; end if;
  update public.push_subscriptions s
     set p256dh = coalesce(nullif(p_p256dh, ''), s.p256dh),
         auth = coalesce(nullif(p_auth, ''), s.auth),
         device_id = coalesce(p_device_id, s.device_id),
         user_agent = coalesce(left(p_user_agent, 300), s.user_agent),
         lang = coalesce(p_lang, s.lang),
         is_active = true,
         user_id = coalesce(auth.uid(), s.user_id),
         updated_at = now()
   where s.endpoint = p_endpoint and s.promotion_id = v_promo;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- A5) عند تسجيل الخروج: يُفصل الجهاز عن الحساب حتى لا تصله إشعارات الحساب السابق
create or replace function public.release_push_subscription_user(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  update public.push_subscriptions set user_id = null, updated_at = now()
  where endpoint = p_endpoint and user_id is not null;
$$;

grant execute on function public.save_push_subscription(text,text,text,text,text,text,uuid) to anon, authenticated, service_role;
grant execute on function public.refresh_push_subscription(text,text,text,text,text,text) to anon, authenticated, service_role;
grant execute on function public.release_push_subscription_user(text) to anon, authenticated, service_role;

-- A6) الإرسال الجماعي (إعلان): فقط أجهزة هذه الدفعة، واستبعاد أي جهاز مربوط بحساب لا ينتمي لها
create or replace function public.get_active_push_subscriptions(p_promo uuid default null)
returns table(id uuid, endpoint text, p256dh text, auth text)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_promo is null then
    if not public.is_platform_admin() then raise exception 'forbidden'; end if;
  elsif not public.can_manage_promotion(p_promo) then
    raise exception 'forbidden';
  end if;
  return query
    select s.id, s.endpoint, s.p256dh, s.auth
    from public.push_subscriptions s
    where s.is_active
      and s.endpoint is not null and s.p256dh is not null and s.auth is not null
      and (p_promo is null or s.promotion_id = p_promo)
      and (s.user_id is null or public.push_user_in_promotion(s.user_id, s.promotion_id));
end $$;

-- A7) نشر تقرير مالي ← إشعار محفوظ لخريجي تلك الدفعة فقط
create or replace function public.notify_graduates_on_report_published()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'published' and (tg_op = 'INSERT' or old.status is distinct from 'published') then
    insert into public.graduate_notifications(promotion_id, user_id, title, body, url)
    select new.promotion_id, g.user_id,
           'تم نشر تقرير مالي جديد',
           'نُشر تقرير جديد: ' || coalesce(nullif(btrim(new.title_ar), ''), 'التقرير المالي') || '. افتح مساحة الخريج للاطلاع عليه.',
           '?graduate=1'
    from public.graduate_accounts g
    where g.promotion_id = new.promotion_id and g.user_id is not null;
  end if;
  return new;
end $$;
drop trigger if exists promotion_report_published_notification on public.promotion_financial_reports;
create trigger promotion_report_published_notification
  after insert or update of status on public.promotion_financial_reports
  for each row execute function public.notify_graduates_on_report_published();

-- ---------------------------------------------------------------------------
-- B) إخفاء الفئات من الخادم (يُطبَّق على كل المستخدمين بلا استثناء)
-- ---------------------------------------------------------------------------
create or replace function public.category_is_visible(_promotion_id uuid, _category text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select case upper(coalesce(_category, ''))
      when 'A' then coalesce(s.show_category_a, true)
      when 'B' then coalesce(s.show_category_b, true)
      when 'C' then coalesce(s.show_category_c, true)
      when 'D' then coalesce(s.show_category_d, true)
      else true end
    from public.settings s where s.promotion_id = _promotion_id order by s.id limit 1
  ), true);
$$;
grant execute on function public.category_is_visible(uuid, text) to anon, authenticated, service_role;

create or replace function public.public_graduate_roster_stats(_promotion_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_a integer := 100; v_b integer := 100; v_c integer := 150; v_d integer := 0;
  v_total bigint := 0; v_paid bigint := 0; v_cat_a bigint := 0; v_cat_b bigint := 0; v_cat_c bigint := 0; v_cat_d bigint := 0;
  v_specialties jsonb := '{}'::jsonb;
begin
  if _promotion_id is null or not public.mp_can_read(_promotion_id) then raise exception 'PROMOTION_CONTEXT_REQUIRED'; end if;
  select coalesce(s.cat_a_limit, 100), coalesce(s.cat_b_limit, 100), coalesce(s.cat_c_limit, 150), coalesce(s.cat_d_limit, 0)
    into v_a, v_b, v_c, v_d from public.settings s where s.promotion_id = _promotion_id order by s.id limit 1;
  v_a := greatest(coalesce(v_a, 100), 0); v_b := greatest(coalesce(v_b, 100), 0);
  v_c := greatest(coalesce(v_c, 150), 0); v_d := greatest(coalesce(v_d, 0), 0);
  select count(*), count(*) filter (where st.payment_order_index is not null) into v_total, v_paid
    from public.students st where st.promotion_id = _promotion_id;
  if v_paid = 0 then
    v_cat_a := least(v_total, v_a);
    v_cat_b := least(greatest(v_total - v_cat_a, 0), v_b);
    v_cat_c := least(greatest(v_total - v_cat_a - v_cat_b, 0), v_c);
    v_cat_d := least(greatest(v_total - v_cat_a - v_cat_b - v_cat_c, 0), v_d);
  else
    select count(*) filter (where public.student_category(st.payment_order_index, _promotion_id) = 'A'),
           count(*) filter (where public.student_category(st.payment_order_index, _promotion_id) = 'B'),
           count(*) filter (where public.student_category(st.payment_order_index, _promotion_id) = 'C'),
           count(*) filter (where public.student_category(st.payment_order_index, _promotion_id) = 'D')
      into v_cat_a, v_cat_b, v_cat_c, v_cat_d
      from public.students st where st.promotion_id = _promotion_id and st.payment_order_index is not null;
  end if;
  select coalesce(jsonb_object_agg(counts.specialty_id::text, counts.n), '{}'::jsonb) into v_specialties
    from (select st.specialty_id, count(*)::integer as n from public.students st
          where st.promotion_id = _promotion_id and st.specialty_id is not null group by st.specialty_id) counts;
  return jsonb_build_object(
    'total', v_total,
    -- الفئة المخفية تُرجَع null: لا يصل رقمها إلى أي متصفح
    'categories', jsonb_build_object(
      'A', case when public.category_is_visible(_promotion_id, 'A') then to_jsonb(v_cat_a) else null end,
      'B', case when public.category_is_visible(_promotion_id, 'B') then to_jsonb(v_cat_b) else null end,
      'C', case when public.category_is_visible(_promotion_id, 'C') then to_jsonb(v_cat_c) else null end,
      'D', case when public.category_is_visible(_promotion_id, 'D') then to_jsonb(v_cat_d) else null end),
    'unassigned', greatest(v_total - v_cat_a - v_cat_b - v_cat_c - v_cat_d, 0),
    'specialties', v_specialties);
end $$;

create or replace function public.search_student(_reg text)
returns table(full_name text, full_name_fr text, registration_number text, phone text, sash_name text,
              specialty_name text, specialty_name_fr text, order_index integer, category text)
language sql stable security definer set search_path = public as $$
  select st.full_name, st.full_name_fr, st.registration_number, st.phone, st.sash_name, sp.name, sp.name_fr,
         st.payment_order_index,
         case when public.category_is_visible(st.promotion_id, public.student_category(st.payment_order_index, st.promotion_id))
              then public.student_category(st.payment_order_index, st.promotion_id) else null end
  from public.students st
  left join public.specialties sp on sp.id = st.specialty_id and sp.promotion_id = st.promotion_id
  join public.promotions p on p.id = st.promotion_id
  where st.promotion_id = public.current_promotion_id()
    and public.mp_can_read(st.promotion_id)
    and upper(btrim(_reg)) ~ public.registration_mask_regex(p.registration_mask)
    and upper(btrim(st.registration_number)) = upper(btrim(_reg))
    and st.payment_order_index is not null
    and exists (
      select 1 from public.graduate_accounts g
      join public.subscription_requests r on r.account_id = g.id and r.promotion_id = g.promotion_id
      where g.promotion_id = st.promotion_id
        and (g.student_id = st.id or upper(btrim(g.registration_number)) = upper(btrim(st.registration_number)))
        and r.status = 'approved')
  order by st.payment_order_index, st.id limit 1;
$$;

-- ---------------------------------------------------------------------------
-- C) استعادة كلمة مرور الخريج
-- ---------------------------------------------------------------------------
create table if not exists public.platform_password_reset_settings (
  id boolean primary key default true check (id),
  mode text not null default 'approval' check (mode in ('approval', 'email_code')),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
insert into public.platform_password_reset_settings(id, mode) values (true, 'approval') on conflict (id) do nothing;
alter table public.platform_password_reset_settings enable row level security;

create table if not exists public.graduate_password_reset_requests (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  account_id uuid not null references public.graduate_accounts(id) on delete cascade,
  user_id uuid not null,
  registration_number text not null,
  email text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','used','expired')),
  rejection_reason text,
  decided_by uuid,
  decided_at timestamptz,
  expires_at timestamptz,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists graduate_password_reset_one_pending on public.graduate_password_reset_requests(account_id) where status = 'pending';
create index if not exists graduate_password_reset_requests_lookup on public.graduate_password_reset_requests(promotion_id, status, created_at desc);
alter table public.graduate_password_reset_requests enable row level security;
drop policy if exists graduate_password_reset_platform_select on public.graduate_password_reset_requests;
create policy graduate_password_reset_platform_select on public.graduate_password_reset_requests
  for select to authenticated using (public.is_platform_admin());

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'graduate_password_reset_requests') then
    alter publication supabase_realtime add table public.graduate_password_reset_requests;
  end if;
end $$;

create or replace function public.get_password_reset_mode()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select mode from public.platform_password_reset_settings where id), 'approval');
$$;

create or replace function public.platform_set_password_reset_mode(_mode text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  if _mode not in ('approval', 'email_code') then raise exception 'INVALID_RESET_MODE'; end if;
  insert into public.platform_password_reset_settings(id, mode, updated_by, updated_at) values (true, _mode, auth.uid(), now())
  on conflict (id) do update set mode = excluded.mode, updated_by = excluded.updated_by, updated_at = now();
  return _mode;
end $$;

-- مطابقة هوية الخريج: رقم التسجيل (حساب واحد فقط) + البريد المسجَّل في Auth
create or replace function public.mp_match_graduate_reset_identity(_promotion_id uuid, _registration text, _email text)
returns table(account_id uuid, user_id uuid, full_name text, registration_number text, email text)
language sql stable security definer set search_path = public, auth as $$
  with acc as (
    select g.id, g.user_id, g.full_name, g.registration_number
    from public.graduate_accounts g
    where g.promotion_id = _promotion_id and upper(btrim(g.registration_number)) = upper(btrim(coalesce(_registration, '')))
  )
  select a.id, a.user_id, a.full_name, a.registration_number, lower(u.email)
  from acc a join auth.users u on u.id = a.user_id
  where (select count(*) from acc) = 1 and lower(btrim(coalesce(u.email, ''))) = lower(btrim(coalesce(_email, '')))
$$;
revoke all on function public.mp_match_graduate_reset_identity(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mp_match_graduate_reset_identity(uuid, text, text) to service_role;

create or replace function public.svc_request_graduate_password_reset(_promotion_id uuid, _registration text, _email text)
returns jsonb language plpgsql security definer set search_path = public, auth as $$
declare m record; v_mode text := public.get_password_reset_mode(); v_req uuid; v_status text; v_recent integer; v_promo integer;
begin
  select * into m from public.mp_match_graduate_reset_identity(_promotion_id, _registration, _email);
  if not found then return jsonb_build_object('matched', false, 'mode', v_mode); end if;
  if v_mode = 'email_code' then
    return jsonb_build_object('matched', true, 'mode', 'email_code', 'user_id', m.user_id, 'email', m.email);
  end if;
  update public.graduate_password_reset_requests set status = 'expired'
    where account_id = m.account_id and status = 'approved' and expires_at <= now();
  select id, status into v_req, v_status from public.graduate_password_reset_requests
    where account_id = m.account_id and status in ('pending', 'approved') order by created_at desc limit 1;
  if v_req is not null then
    return jsonb_build_object('matched', true, 'mode', 'approval', 'status', v_status, 'created', false, 'request_id', v_req, 'user_id', m.user_id);
  end if;
  -- حساب فعّل المشرف الرئيسي استعادته مسبقاً (الآلية القديمة) ← موافقة جاهزة بلا طلب ثانٍ
  if exists (select 1 from public.graduate_accounts where id = m.account_id and password_reset_required) then
    insert into public.graduate_password_reset_requests(promotion_id, account_id, user_id, registration_number, email, status, decided_at, expires_at)
      values (_promotion_id, m.account_id, m.user_id, m.registration_number, m.email, 'approved', now(), now() + interval '24 hours')
      returning id into v_req;
    return jsonb_build_object('matched', true, 'mode', 'approval', 'status', 'approved', 'created', false, 'request_id', v_req, 'user_id', m.user_id);
  end if;
  select count(*) into v_recent from public.graduate_password_reset_requests
    where account_id = m.account_id and created_at > now() - interval '24 hours';
  if v_recent >= 5 then return jsonb_build_object('matched', true, 'mode', 'approval', 'status', 'throttled', 'created', false); end if;
  insert into public.graduate_password_reset_requests(promotion_id, account_id, user_id, registration_number, email)
    values (_promotion_id, m.account_id, m.user_id, m.registration_number, m.email) returning id into v_req;
  select number into v_promo from public.promotions where id = _promotion_id;
  insert into public.graduate_notifications(promotion_id, user_id, title, body, url)
  select _promotion_id, a.user_id, 'طلب إعادة تعيين كلمة المرور',
         coalesce(m.full_name, 'خريج') || ' — رقم التسجيل ' || m.registration_number || ' (الدفعة ' || coalesce(v_promo::text, '') || ') يطلب إعادة تعيين كلمة المرور.',
         '?reset-requests=1'
  from public.admins a where a.is_platform and coalesce(a.is_active, true) and a.user_id is not null;
  return jsonb_build_object('matched', true, 'mode', 'approval', 'status', 'pending', 'created', true, 'request_id', v_req,
                            'user_id', m.user_id, 'full_name', m.full_name, 'registration_number', m.registration_number, 'promotion_number', v_promo);
end $$;

create or replace function public.svc_graduate_password_reset_status(_promotion_id uuid, _registration text, _email text)
returns jsonb language plpgsql security definer set search_path = public, auth as $$
declare m record; r record;
begin
  select * into m from public.mp_match_graduate_reset_identity(_promotion_id, _registration, _email);
  if not found then return jsonb_build_object('status', 'none', 'mode', public.get_password_reset_mode()); end if;
  update public.graduate_password_reset_requests set status = 'expired'
    where account_id = m.account_id and status = 'approved' and expires_at <= now();
  select status, rejection_reason into r from public.graduate_password_reset_requests
    where account_id = m.account_id and status in ('pending', 'approved', 'rejected') order by created_at desc limit 1;
  if not found then return jsonb_build_object('status', 'none', 'mode', public.get_password_reset_mode()); end if;
  return jsonb_build_object('status', r.status, 'reason', r.rejection_reason, 'mode', public.get_password_reset_mode());
end $$;

create or replace function public.svc_consume_graduate_password_reset(_promotion_id uuid, _registration text, _email text)
returns uuid language plpgsql security definer set search_path = public, auth as $$
declare m record; v_id uuid;
begin
  select * into m from public.mp_match_graduate_reset_identity(_promotion_id, _registration, _email);
  if not found then return null; end if;
  update public.graduate_password_reset_requests set status = 'used', used_at = now()
   where id = (select id from public.graduate_password_reset_requests
               where account_id = m.account_id and status = 'approved' and expires_at > now()
               order by created_at desc limit 1 for update)
  returning id into v_id;
  if v_id is null then return null; end if;
  update public.graduate_accounts set password_reset_required = false, updated_at = now() where id = m.account_id and password_reset_required;
  return m.user_id;
end $$;

revoke all on function public.svc_request_graduate_password_reset(uuid, text, text) from public, anon, authenticated;
revoke all on function public.svc_graduate_password_reset_status(uuid, text, text) from public, anon, authenticated;
revoke all on function public.svc_consume_graduate_password_reset(uuid, text, text) from public, anon, authenticated;
grant execute on function public.svc_request_graduate_password_reset(uuid, text, text) to service_role;
grant execute on function public.svc_graduate_password_reset_status(uuid, text, text) to service_role;
grant execute on function public.svc_consume_graduate_password_reset(uuid, text, text) to service_role;

create or replace function public.platform_decide_graduate_password_reset(_request_id uuid, _decision text, _reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.graduate_password_reset_requests;
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  if _decision not in ('approved', 'rejected') then raise exception 'INVALID_DECISION'; end if;
  select * into r from public.graduate_password_reset_requests where id = _request_id for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if r.status <> 'pending' then raise exception 'REQUEST_ALREADY_DECIDED'; end if;
  if _decision = 'approved' then
    update public.graduate_password_reset_requests
       set status = 'approved', decided_by = auth.uid(), decided_at = now(), expires_at = now() + interval '24 hours'
     where id = r.id;
    insert into public.graduate_notifications(promotion_id, user_id, title, body, url)
    values (r.promotion_id, r.user_id, 'تمت الموافقة على إعادة تعيين كلمة المرور',
            'وافق المشرف الرئيسي على طلبك. افتح «نسيت كلمة المرور» وأدخل بريدك ورقم التسجيل لتعيين كلمة مرور جديدة (صالح 24 ساعة).',
            '?graduate=1&password-reset=1');
  else
    update public.graduate_password_reset_requests
       set status = 'rejected', decided_by = auth.uid(), decided_at = now(), rejection_reason = nullif(btrim(coalesce(_reason, '')), '')
     where id = r.id;
    insert into public.graduate_notifications(promotion_id, user_id, title, body, url)
    values (r.promotion_id, r.user_id, 'تم رفض طلب إعادة تعيين كلمة المرور',
            'رُفض طلب إعادة تعيين كلمة المرور' || coalesce(': ' || nullif(btrim(coalesce(_reason, '')), ''), '') || '. تواصل مع الإدارة.',
            '?graduate=1');
  end if;
  return jsonb_build_object('ok', true, 'request_id', r.id, 'status', _decision, 'user_id', r.user_id, 'promotion_id', r.promotion_id);
end $$;

create or replace function public.platform_list_graduate_password_reset_requests(_status text default null)
returns table(id uuid, promotion_id uuid, promotion_number integer, full_name text, registration_number text, email text,
              status text, rejection_reason text, created_at timestamptz, decided_at timestamptz, expires_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  return query
    select r.id, r.promotion_id, p.number, g.full_name, r.registration_number, r.email, r.status, r.rejection_reason,
           r.created_at, r.decided_at, r.expires_at
    from public.graduate_password_reset_requests r
    join public.promotions p on p.id = r.promotion_id
    left join public.graduate_accounts g on g.id = r.account_id
    where _status is null or r.status = _status
    order by (r.status = 'pending') desc, r.created_at desc limit 300;
end $$;

revoke all on function public.platform_set_password_reset_mode(text) from public, anon;
revoke all on function public.platform_decide_graduate_password_reset(uuid, text, text) from public, anon;
revoke all on function public.platform_list_graduate_password_reset_requests(text) from public, anon;
grant execute on function public.get_password_reset_mode() to anon, authenticated, service_role;
grant execute on function public.platform_set_password_reset_mode(text) to authenticated, service_role;
grant execute on function public.platform_decide_graduate_password_reset(uuid, text, text) to authenticated, service_role;
grant execute on function public.platform_list_graduate_password_reset_requests(text) to authenticated, service_role;
