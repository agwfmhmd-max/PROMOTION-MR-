-- REVIEW ONLY: لم يُنفّذ هذا الملف على أي قاعدة Supabase ضمن دمج v13.
-- لا تنقله إلى supabase/migrations ولا تطبّقه قبل مراجعة الاعتماديات والمخاطر.
-- Developer: Mohamed Dah Agove
-- =====================================================================
-- تحصين أمني (قائمة 27 فحصاً): صلاحيات الدوال والجداول، دفاع من التعداد،
-- سجل نشاط، قيود الرفع، وفصل اشتراكات الإشعارات.
-- لا يغيّر سلوك الموقع للمستخدمين العاديين.
-- =====================================================================

-- ---------- (03) قفل الداتابيس: صلاحيات الدوال ----------
-- 1) دوال المشغِّلات (triggers) لا تُستدعى كـ RPC أبداً
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

-- 2) دوال الإدارة (تتطلب تسجيل دخول): إزالة تنفيذها عن الزوار غير المسجلين
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prorettype <> 'trigger'::regtype
      and (p.proname like 'platform\_%' escape '\'
        or p.proname in ('swap_student_order','delete_push_subscriptions','delete_push_subscriptions_by_endpoint',
                         'get_active_push_subscriptions','count_active_push_subscriptions','set_head_payment_confirm',
                         'ordered_students_for_cards'))
  loop
    execute format('revoke execute on function %s from public, anon', r.sig);
    execute format('grant execute on function %s to authenticated, service_role', r.sig);
  end loop;
end $$;

-- 3) دوال خادمية بحتة (لا يستدعيها المتصفح): service_role فقط
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('set_admin_password','confirm_admin_email','user_id_by_email','push_list_subscriptions','push_delete_subscription')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;

-- 4) صلاحيات الجداول: TRUNCATE/REFERENCES/TRIGGER لا يحتاجها التطبيق (TRUNCATE يتجاوز RLS)،
--    والزائر لا يكتب مباشرة في أي جدول (الكتابة عبر RPC معرَّفة بصلاحيات المالك).
do $$
declare r record;
begin
  for r in select quote_ident(schemaname) || '.' || quote_ident(tablename) as t from pg_tables where schemaname = 'public'
  loop
    execute format('revoke truncate, references, trigger on %s from anon, authenticated', r.t);
    execute format('revoke insert, update, delete on %s from anon', r.t);
  end loop;
end $$;
do $$ begin
  alter default privileges for role postgres in schema public revoke insert, update, delete, truncate, references, trigger on tables from anon;
exception when others then null; end $$;

-- 5) search_path ثابت للدوال التي كانت بدونه
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('tg_students_set_order','tg_set_updated_at','touch_push_subscription','students_assign_order_locked')
  loop
    execute format('alter function %s set search_path = public', r.sig);
  end loop;
end $$;

-- ---------- (12) حد الطلبات ----------
create table if not exists public.api_rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);
alter table public.api_rate_limits enable row level security;
revoke all on public.api_rate_limits from anon, authenticated;

create or replace function public.check_rate_limit(_key text, _limit integer, _window_seconds integer default 60)
returns void language plpgsql security definer set search_path = public as $$
declare v_hdr json; v_ip text; v_start timestamptz; v_hits integer;
begin
  begin v_hdr := nullif(current_setting('request.headers', true), '')::json; exception when others then v_hdr := null; end;
  if v_hdr is null then return; end if;  -- استدعاء داخلي/SQL مباشر: بلا حد
  v_ip := coalesce(nullif(v_hdr->>'cf-connecting-ip',''), nullif(v_hdr->>'x-real-ip',''),
                   nullif(btrim(split_part(coalesce(v_hdr->>'x-forwarded-for',''), ',', 1)),''), 'unknown');
  v_start := to_timestamp(floor(extract(epoch from now()) / _window_seconds) * _window_seconds);
  insert into public.api_rate_limits (bucket, window_start, hits) values (_key || ':' || md5(v_ip), v_start, 1)
  on conflict (bucket, window_start) do update set hits = public.api_rate_limits.hits + 1
  returning hits into v_hits;
  if random() < 0.01 then delete from public.api_rate_limits where window_start < now() - interval '1 hour'; end if;
  if v_hits > _limit then raise exception 'RATE_LIMITED' using errcode = 'P0001'; end if;
end $$;
revoke execute on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;

-- ---------- (06) تحقق السيرفر + خصوصية الهاتف + حد الطلبات على البحث العام ----------
create or replace function public.search_student(_reg text)
returns table(full_name text, full_name_fr text, registration_number text, phone text, sash_name text,
              specialty_name text, specialty_name_fr text, order_index integer, category text)
language plpgsql security definer set search_path to 'public' as $function$
begin
  perform public.check_rate_limit('search_student', 40, 60);
  return query
  select st.full_name, st.full_name_fr, st.registration_number,
         case when coalesce((select s.show_phone_in_search from public.settings s where s.promotion_id = st.promotion_id order by s.id limit 1), true)
              then st.phone else null end,
         st.sash_name, sp.name, sp.name_fr,
         public.student_display_rank(st.id),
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
end $function$;

-- ---------- اشتراكات الإشعارات: لا كتابة مجهولة مباشرة، وحصر الوجهات بخدمات الدفع المعروفة ----------
drop policy if exists mp_scope_insert on public.push_subscriptions;
drop policy if exists push_subscriptions_tenant_update on public.push_subscriptions;
drop policy if exists push_subscriptions_tenant_delete on public.push_subscriptions;
drop policy if exists push_subscriptions_owner_insert on public.push_subscriptions;
drop policy if exists push_subscriptions_owner_update on public.push_subscriptions;
drop policy if exists push_subscriptions_owner_delete on public.push_subscriptions;
create policy push_subscriptions_owner_insert on public.push_subscriptions for insert to authenticated
  with check (promotion_id = public.current_promotion_id() and (user_id is null or user_id = auth.uid()));
create policy push_subscriptions_owner_update on public.push_subscriptions for update to authenticated
  using (user_id = auth.uid()) with check (promotion_id = public.current_promotion_id() and user_id = auth.uid());
create policy push_subscriptions_owner_delete on public.push_subscriptions for delete to authenticated
  using (user_id = auth.uid());

create or replace function public.delete_own_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions
  where endpoint = p_endpoint and promotion_id = public.current_promotion_id()
    and (user_id is null or user_id = auth.uid());
$$;
revoke execute on function public.delete_own_push_subscription(text) from public;
grant execute on function public.delete_own_push_subscription(text) to anon, authenticated, service_role;

alter table public.push_subscriptions drop constraint if exists push_endpoint_allowed;
alter table public.push_subscriptions add constraint push_endpoint_allowed
  check (endpoint ~* '^https://([a-z0-9-]+\.)*(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com|push\.samsungosp\.com)(:[0-9]{2,5})?/') not valid;
alter table public.push_subscriptions validate constraint push_endpoint_allowed;

-- ---------- (08) سجل النشاط ----------
create table if not exists public.activity_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  actor_role text,
  action text not null,
  table_name text not null,
  row_id text,
  promotion_id uuid,
  changes jsonb
);
create index if not exists activity_log_at_idx on public.activity_log (at desc);
create index if not exists activity_log_promo_idx on public.activity_log (promotion_id, at desc);
alter table public.activity_log enable row level security;
revoke all on public.activity_log from anon, authenticated;
grant select on public.activity_log to authenticated;
drop policy if exists activity_log_platform_read on public.activity_log;
create policy activity_log_platform_read on public.activity_log for select to authenticated using (public.is_platform_admin());

create or replace function public.log_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_old jsonb; v_new jsonb; v_row jsonb; v_changes jsonb;
begin
  begin
    v_old := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end;
    v_new := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end;
    v_row := coalesce(v_new, v_old);
    if tg_op = 'UPDATE' then
      select jsonb_object_agg(n.key, jsonb_build_object('from', o.value, 'to', n.value)) into v_changes
      from jsonb_each(v_new) n left join jsonb_each(v_old) o on o.key = n.key
      where n.value is distinct from o.value
        and n.key not in ('updated_at','phone','sender_phone','password','endpoint','p256dh','auth');
      if v_changes is null then return new; end if;
    else
      v_changes := jsonb_strip_nulls(jsonb_build_object(
        'id', v_row->'id', 'email', v_row->'email', 'role', v_row->'role', 'status', v_row->'status',
        'registration_number', v_row->'registration_number', 'is_platform', v_row->'is_platform'));
    end if;
    insert into public.activity_log (actor, actor_role, action, table_name, row_id, promotion_id, changes)
    values (auth.uid(), auth.role(), tg_op, tg_table_name, v_row->>'id',
            nullif(v_row->>'promotion_id','')::uuid, v_changes);
  exception when others then null;  -- السجل لا يعطّل أي عملية
  end;
  return coalesce(new, old);
end $$;
revoke execute on function public.log_activity() from public, anon, authenticated;

drop trigger if exists zz_log_admins on public.admins;
create trigger zz_log_admins after insert or update or delete on public.admins for each row execute function public.log_activity();
drop trigger if exists zz_log_settings on public.settings;
create trigger zz_log_settings after update on public.settings for each row execute function public.log_activity();
drop trigger if exists zz_log_promotions on public.promotions;
create trigger zz_log_promotions after update or delete on public.promotions for each row execute function public.log_activity();
drop trigger if exists zz_log_requests on public.subscription_requests;
create trigger zz_log_requests after update on public.subscription_requests for each row execute function public.log_activity();
drop trigger if exists zz_log_students_delete on public.students;
create trigger zz_log_students_delete after delete on public.students for each row execute function public.log_activity();

-- ---------- (18) قيود الرفع على حاويات التخزين ----------
update storage.buckets set file_size_limit = 6291456,  allowed_mime_types = array['image/jpeg','image/png','image/webp'] where id = 'student-photos';
update storage.buckets set file_size_limit = 10485760, allowed_mime_types = array['image/jpeg','image/png','image/webp'] where id = 'graduate-private';

-- العرض المالي المجمَّع للقراءة فقط
revoke insert, update, delete, truncate, references, trigger on public.promotion_financial_totals from anon, authenticated;
