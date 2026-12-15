-- 2026-12-15: (1) رئيس الدفعة لا يؤكد الدفع إلا بمنح المشرف الرئيسي الصلاحية
--             (2) ترتيب الخريج داخل تخصصه عند تعدد التخصصات (للعرض فقط؛ الفئات تبقى على الترتيب العام)
--             (3) حماية ظهور الفئات: يتحكم بها المشرف الرئيسي فقط ولا يمكن لأي حفظ إعدادات آخر أن يعيد إظهارها
begin;

-- ===== 1) صلاحية تأكيد الدفع لرئيس الدفعة =====
alter table public.promotions add column if not exists head_can_confirm_payments boolean not null default false;

create or replace function public.platform_set_head_payment_confirmation(_promotion_id uuid, _allowed boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  update public.promotions set head_can_confirm_payments = coalesce(_allowed, false), updated_at = now() where id = _promotion_id;
  if not found then raise exception 'PROMOTION_NOT_FOUND'; end if;
  return coalesce(_allowed, false);
end $$;
revoke all on function public.platform_set_head_payment_confirmation(uuid, boolean) from public, anon;
grant execute on function public.platform_set_head_payment_confirmation(uuid, boolean) to authenticated;

create or replace function public.can_review_payments(_promotion_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_platform_admin()
    or exists (select 1 from public.admins a
               where a.user_id = auth.uid() and coalesce(a.is_active, true)
                 and a.promotion_id = _promotion_id and a.role = 'finance')
    or exists (select 1 from public.promotion_staff s
               where s.user_id = auth.uid() and s.promotion_id = _promotion_id and s.is_active and s.role = 'finance')
    or (exists (select 1 from public.admins a
                where a.user_id = auth.uid() and coalesce(a.is_active, true)
                  and a.promotion_id = _promotion_id and a.role = 'super_admin' and a.is_platform is not true)
        and coalesce((select p.head_can_confirm_payments from public.promotions p where p.id = _promotion_id), false));
$$;
revoke all on function public.can_review_payments(uuid) from public, anon;
grant execute on function public.can_review_payments(uuid) to authenticated, service_role;

drop policy if exists subscription_requests_review on public.subscription_requests;
create policy subscription_requests_review on public.subscription_requests for update to authenticated
  using (public.can_review_payments(promotion_id)) with check (public.can_review_payments(promotion_id));

create or replace function public.review_subscription_request(_request_id uuid,_status text,_reason text default null)
returns public.subscription_requests language plpgsql security definer set search_path=public as $$
declare
  v public.subscription_requests; g public.graduate_accounts; s public.students;
  v_spec uuid; v_spec_count integer; v_paid_order integer;
  v_receipt text; v_invoice_id uuid;
begin
  select * into v from public.subscription_requests where id=_request_id for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if not public.can_review_payments(v.promotion_id) then raise exception 'FORBIDDEN'; end if;
  if _status not in ('approved','rejected') then raise exception 'INVALID_DECISION'; end if;
  if _status='rejected' and length(btrim(coalesce(_reason,'')))<3 then raise exception 'REJECTION_REASON_REQUIRED'; end if;
  if v.status <> 'pending' then raise exception 'REQUEST_ALREADY_REVIEWED'; end if;
  -- قاعدة الأقدمية FIFO؛ يتجاوزها فقط مسار الدفع النقدي المصرَّح به.
  if coalesce(current_setting('promo.cash_confirm', true), '') <> '1'
     and exists(
       select 1 from public.subscription_requests prior
       where prior.promotion_id=v.promotion_id and prior.status='pending'
         and (prior.created_at<v.created_at or (prior.created_at=v.created_at and prior.id<v.id))
     ) then raise exception 'PREVIOUS_REQUEST_UNREVIEWED'; end if;
  select * into g from public.graduate_accounts where id=v.account_id and promotion_id=v.promotion_id for update;
  if not found then raise exception 'GRADUATE_ACCOUNT_NOT_FOUND'; end if;

  if _status='approved' then
    if g.membership_status='active' or exists(select 1 from public.subscription_requests where account_id=g.id and status='approved' and id<>v.id) then raise exception 'SUBSCRIPTION_ALREADY_APPROVED'; end if;
    perform 1 from public.promotions where id=v.promotion_id for update;
    select count(*) into v_spec_count from public.specialties where promotion_id=v.promotion_id;
    select id into v_spec from public.specialties where promotion_id=v.promotion_id order by created_at,id limit 1;
    if v_spec_count=0 then
      insert into public.specialties(name,code,promotion_id) values('عام','GEN',v.promotion_id) returning id into v_spec;
      v_spec_count:=1;
    end if;
    if v_spec_count>1 then
      if g.specialty_id is null or not exists(select 1 from public.specialties where id=g.specialty_id and promotion_id=g.promotion_id) then raise exception 'SPECIALTY_REQUIRED'; end if;
      v_spec:=g.specialty_id;
    elsif v_spec_count=1 then v_spec:=coalesce(g.specialty_id,v_spec);
    end if;
    select * into s from public.students where promotion_id=g.promotion_id and upper(btrim(registration_number))=upper(btrim(g.registration_number)) limit 1 for update;
    if found then
      if s.specialty_id<>v_spec then raise exception 'STUDENT_SPECIALTY_MISMATCH'; end if;
      update public.students set full_name=g.full_name,full_name_fr=coalesce(g.full_name_fr,full_name_fr),phone=coalesce(nullif(g.phone,''),phone),certificate_name=coalesce(nullif(g.certificate_name,''),certificate_name),sash_name=coalesce(nullif(g.sash_name,''),sash_name) where id=s.id;
    else
      insert into public.students(full_name,full_name_fr,registration_number,phone,certificate_name,sash_name,specialty_id,created_by,promotion_id)
      values(g.full_name,g.full_name_fr,g.registration_number,g.phone,g.certificate_name,g.sash_name,v_spec,auth.uid(),g.promotion_id) returning * into s;
    end if;
    -- الترتيب العام للدفعة (تعتمد عليه الفئات)؛ ترتيب كل تخصص يُحسب للعرض عبر student_display_rank.
    select coalesce(max(payment_order_index),0)+1 into v_paid_order from public.students where promotion_id=v.promotion_id;
    update public.students set payment_order_index=v_paid_order where id=s.id;
    update public.graduate_accounts set membership_status='active',student_id=s.id,specialty_id=v_spec,updated_at=now() where id=g.id;
    update public.subscription_requests set status='approved',rejection_reason=null,reviewed_by=auth.uid(),reviewed_at=now(),updated_at=now() where id=v.id returning * into v;
    -- مشغّل zzz_issue_payment_invoice يصدر الفاتورة عند التحديث أعلاه؛ نرفق رقم الوصل ورابطها بالإشعار.
    select i.id, i.receipt_number into v_invoice_id, v_receipt
      from public.payment_invoices i where i.request_id=v.id;
    insert into public.graduate_notifications(promotion_id,user_id,title,body,url)
      values(v.promotion_id,g.user_id,'تم تأكيد الدفع وإصدار الفاتورة',
        'تم تأكيد دفعك وتفعيل عضويتك وإضافتك إلى قائمة طلاب تخصصك. فاتورتك رقم '||coalesce(v_receipt,'—')||' جاهزة للعرض والتنزيل والطباعة.',
        '?graduate=1&invoice='||coalesce(v_invoice_id::text,''));
  else
    update public.subscription_requests set status='rejected',rejection_reason=btrim(_reason),reviewed_by=auth.uid(),reviewed_at=now(),updated_at=now() where id=v.id returning * into v;
    insert into public.graduate_notifications(promotion_id,user_id,title,body,url) values(v.promotion_id,g.user_id,'تم رفض الاشتراك','تم رفض طلب اشتراكك: '||btrim(_reason)||'. يمكنك إعادة التقديم.','?graduate=1');
  end if;
  return v;
end $$;

-- ===== 2) الترتيب داخل التخصص =====
create or replace function public.student_display_rank(_student_id uuid)
returns integer language sql stable security definer set search_path = public as $$
  select case
    when (select count(*) from public.specialties sp where sp.promotion_id = s.promotion_id) <= 1 then s.payment_order_index
    else (select count(*)::integer from public.students x
          where x.promotion_id = s.promotion_id and x.specialty_id is not distinct from s.specialty_id
            and x.payment_order_index is not null and x.payment_order_index <= s.payment_order_index)
  end
  from public.students s
  where s.id = _student_id and s.payment_order_index is not null and public.mp_can_read(s.promotion_id);
$$;
grant execute on function public.student_display_rank(uuid) to anon, authenticated, service_role;

create or replace function public.search_student(_reg text)
returns table(full_name text, full_name_fr text, registration_number text, phone text, sash_name text,
              specialty_name text, specialty_name_fr text, order_index integer, category text)
language sql stable security definer set search_path = public as $$
  select st.full_name, st.full_name_fr, st.registration_number, st.phone, st.sash_name, sp.name, sp.name_fr,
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
$$;

-- ===== 3) ظهور الفئات =====
insert into public.settings (promotion_id)
select p.id from public.promotions p
where not exists (select 1 from public.settings s where s.promotion_id = p.id);

create or replace function public.category_is_visible(_promotion_id uuid, _category text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when s.show_category_stats is false then false   -- المفتاح العام مُطفأ: لا فئات في أي مكان
      else case upper(coalesce(_category, ''))
        when 'A' then coalesce(s.show_category_a, true)
        when 'B' then coalesce(s.show_category_b, true)
        when 'C' then coalesce(s.show_category_c, true)
        when 'D' then coalesce(s.show_category_d, true)
        else true end
    end
    from public.settings s where s.promotion_id = _promotion_id order by s.id limit 1
  ), false);
$$;
grant execute on function public.category_is_visible(uuid, text) to anon, authenticated, service_role;

create or replace function public.guard_settings_category_visibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_platform_admin() then
    new.show_category_a := old.show_category_a;
    new.show_category_b := old.show_category_b;
    new.show_category_c := old.show_category_c;
    new.show_category_d := old.show_category_d;
  end if;
  return new;
end $$;
drop trigger if exists guard_settings_category_visibility on public.settings;
create trigger guard_settings_category_visibility
  before update on public.settings
  for each row execute function public.guard_settings_category_visibility();

-- ===== 4) علم واحد لصلاحية رئيس الدفعة + الترتيب العام + الدفع النقدي برئيس الدفعة المصرَّح له =====
create or replace function public.mp_head_payment_granted(_promotion_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select auth.uid() is not null
    and exists (select 1 from public.admins a
                where a.user_id = auth.uid() and coalesce(a.is_active, true)
                  and a.promotion_id = _promotion_id and a.role = 'super_admin' and a.is_platform is not true)
    and coalesce((select p.head_can_confirm_payments from public.promotions p where p.id = _promotion_id), false);
$$;

create or replace function public.mp_finance_reviewer(_promotion_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select auth.uid() is not null and public.can_review_payments(_promotion_id);
$$;

create or replace function public.get_head_payment_confirm(_promotion_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select case when public.mp_feature_admin(_promotion_id, array['finance','super_admin'])
    then coalesce((select p.head_can_confirm_payments from public.promotions p where p.id = _promotion_id), false) else false end;
$$;

create or replace function public.set_head_payment_confirm(_promotion_id uuid, _enabled boolean)
returns boolean language sql security definer set search_path to 'public' as $$
  select public.platform_set_head_payment_confirmation(_promotion_id, _enabled);
$$;

create or replace function public.platform_confirm_cash_payment(_promotion_id uuid, _registration text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare g public.graduate_accounts; v_n integer; v_req uuid; v_inv public.payment_invoices;
begin
  if auth.uid() is null or not (public.is_platform_admin() or public.mp_head_payment_granted(_promotion_id)) then raise exception 'FORBIDDEN'; end if;
  select count(*) into v_n from public.graduate_accounts a where a.promotion_id = _promotion_id and upper(btrim(a.registration_number)) = upper(btrim(coalesce(_registration, '')));
  if v_n <> 1 then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  select * into g from public.graduate_accounts a where a.promotion_id = _promotion_id and upper(btrim(a.registration_number)) = upper(btrim(_registration)) for update;
  if g.membership_status = 'active' or exists (select 1 from public.subscription_requests r where r.account_id = g.id and r.status = 'approved') then raise exception 'SUBSCRIPTION_ALREADY_APPROVED'; end if;
  if exists (select 1 from public.subscription_requests r where r.account_id = g.id and r.status = 'pending') then raise exception 'PENDING_REQUEST_EXISTS'; end if;
  perform set_config('promo.cash_confirm', '1', true);
  insert into public.subscription_requests(promotion_id, account_id, bank_id, amount, proof_path, sender_phone, status)
    values (_promotion_id, g.id, null, 1, 'cash:manual', 'CASH-PAYMENT', 'pending') returning id into v_req;
  perform public.review_subscription_request(v_req, 'approved', null);
  perform set_config('promo.cash_confirm', '', true);
  select * into v_inv from public.payment_invoices where request_id = v_req;
  return jsonb_build_object('ok', true, 'request_id', v_req, 'invoice_id', v_inv.id, 'receipt_number', v_inv.receipt_number, 'user_id', g.user_id);
end $$;
revoke all on function public.platform_confirm_cash_payment(uuid, text) from public, anon;
grant execute on function public.platform_confirm_cash_payment(uuid, text) to authenticated;

create or replace function public.rebuild_promotion_payment_order(_promotion_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if _promotion_id is null then raise exception 'PROMOTION_CONTEXT_REQUIRED'; end if;
  update public.students set payment_order_index = null where promotion_id = _promotion_id and payment_order_index is not null;
  with approved as (
    select distinct on (s.id) s.id as student_id,
           coalesce(r.reviewed_at, r.created_at) as paid_at, r.id as request_id
    from public.graduate_accounts g
    join public.subscription_requests r on r.account_id = g.id and r.promotion_id = g.promotion_id and r.status = 'approved'
    join lateral (
      select candidate.id from public.students candidate
      where candidate.promotion_id = g.promotion_id
        and (candidate.id = g.student_id or (g.student_id is null and upper(btrim(candidate.registration_number)) = upper(btrim(g.registration_number))))
      order by (candidate.id = g.student_id) desc nulls last, candidate.id limit 1
    ) s on true
    where g.promotion_id = _promotion_id
    order by s.id, coalesce(r.reviewed_at, r.created_at), r.id
  ), ranked as (
    select a.student_id, row_number() over (order by a.paid_at, a.request_id, a.student_id)::integer as idx from approved a
  )
  update public.students s set payment_order_index = ranked.idx
  from ranked where s.id = ranked.student_id and s.promotion_id = _promotion_id;
end $$;

commit;
