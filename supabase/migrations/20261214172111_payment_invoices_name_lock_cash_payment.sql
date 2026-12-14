-- PROMO MR — فواتير الدفع، قفل أسماء الشهادة/الوشاح بعد الدفع، والدفع النقدي.
-- ملاحظة: هذا الملف نسخة موثّقة من الكائنات المطبّقة فعلاً على مشروع Supabase
-- (الترحيلان payment_invoices_name_lock_cash_payment و invoice_backfill_and_names_table_guard).
-- كل التعريفات idempotent (create or replace / if not exists) فإعادة تشغيله آمنة.
begin;

create sequence if not exists public.payment_receipt_seq;

create table if not exists public.payment_invoices (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  account_id uuid references public.graduate_accounts(id) on delete set null,
  request_id uuid references public.subscription_requests(id) on delete set null,
  user_id uuid,
  receipt_number text not null unique,
  amount numeric not null,
  currency text not null default 'MRU',
  is_cash boolean not null default false,
  snapshot jsonb not null,            -- نسخة ثابتة من البيانات وقت تأكيد الدفع
  confirmed_at timestamptz not null,
  issued_by uuid,
  resent_count integer not null default 0,
  last_resent_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists payment_invoices_one_per_request on public.payment_invoices(request_id) where request_id is not null;
create index if not exists payment_invoices_promotion_idx on public.payment_invoices(promotion_id, confirmed_at desc);
create index if not exists payment_invoices_user_idx on public.payment_invoices(user_id, confirmed_at desc);

alter table public.payment_invoices enable row level security;
drop policy if exists payment_invoices_select on public.payment_invoices;
create policy payment_invoices_select on public.payment_invoices for select to authenticated
  using (user_id = auth.uid() or public.mp_feature_admin(promotion_id, array['finance','super_admin']));
revoke all on public.payment_invoices from anon, authenticated;
grant select on public.payment_invoices to authenticated;   -- الكتابة عبر الدوال فقط

-- قفل أسماء شهادة التكريم والوشاح على الخريج نفسه بعد إرسال الدفع أو تأكيده
create or replace function public.guard_graduate_names_after_payment()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is not null and new.user_id = auth.uid()
     and (new.certificate_name is distinct from old.certificate_name or new.sash_name is distinct from old.sash_name)
     and (old.membership_status = 'active'
          or exists (select 1 from public.subscription_requests r where r.account_id = old.id and r.status in ('pending','approved'))) then
    raise exception 'NAMES_LOCKED_AFTER_PAYMENT';
  end if;
  return new;
end $$;
drop trigger if exists graduate_names_after_payment_guard on public.graduate_accounts;
create trigger graduate_names_after_payment_guard before update of certificate_name, sash_name on public.graduate_accounts
  for each row execute function public.guard_graduate_names_after_payment();

create or replace function public.update_graduate_display_names(_certificate_name text, _sash_name text)
returns public.graduate_accounts language plpgsql security definer set search_path to 'public' as $$
declare v public.graduate_accounts;
begin
  select g.* into v from public.graduate_accounts g where g.user_id = auth.uid() and g.promotion_id = public.current_promotion_id() limit 1 for update;
  if not found then raise exception 'GRADUATE_ACCOUNT_NOT_FOUND'; end if;
  if exists (select 1 from public.promotions p where p.id = v.promotion_id and p.graduate_editing_locked) then raise exception 'GRADUATE_EDITING_LOCKED'; end if;
  if v.membership_status = 'active' or exists (select 1 from public.subscription_requests r where r.account_id = v.id and r.status in ('pending','approved')) then
    raise exception 'NAMES_LOCKED_AFTER_PAYMENT';
  end if;
  update public.graduate_accounts set certificate_name = nullif(left(btrim(_certificate_name), 160), ''), sash_name = nullif(left(btrim(_sash_name), 160), ''), updated_at = now() where id = v.id returning * into v;
  return v;
end $$;

-- إصدار الفاتورة تلقائياً عند الانتقال pending → approved (نسخة ثابتة + رقم وصل فريد)
create or replace function public.issue_payment_invoice()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  g public.graduate_accounts; s public.students; p public.promotions; i public.institutions;
  sp public.specialties; b public.payment_banks; st public.subscription_settings;
  v_spec_count integer; v_rank integer; v_scope text; v_receipt text; v_at timestamptz; v_cash boolean;
  v_name_ar text; v_name_fr text; v_short text; v_snapshot jsonb;
begin
  if not (old.status = 'pending' and new.status = 'approved') then return new; end if;
  if exists (select 1 from public.payment_invoices where request_id = new.id) then return new; end if;
  select * into g from public.graduate_accounts where id = new.account_id;
  select * into s from public.students where id = g.student_id;
  select * into p from public.promotions where id = new.promotion_id;
  select * into i from public.institutions where id = p.institution_id;
  select * into sp from public.specialties where id = coalesce(s.specialty_id, g.specialty_id);
  select * into b from public.payment_banks where id = new.bank_id;
  select * into st from public.subscription_settings where promotion_id = new.promotion_id;
  v_at := coalesce(new.reviewed_at, now());
  v_cash := coalesce(new.proof_path, '') like 'cash:%';
  select count(*) into v_spec_count from public.specialties where promotion_id = new.promotion_id;
  if v_spec_count <= 1 then
    v_rank := s.payment_order_index; v_scope := 'general';
  else
    select count(*) into v_rank from public.students x
      where x.promotion_id = new.promotion_id and x.specialty_id = s.specialty_id
        and x.payment_order_index is not null and x.payment_order_index <= s.payment_order_index;
    v_scope := 'specialty';
  end if;
  v_short := coalesce(nullif(i.short_name, ''), '');
  v_name_ar := coalesce(nullif(btrim(p.name_ar), ''), 'الدفعة ' || p.number || coalesce(' — ' || nullif(i.name_ar, ''), ''));
  v_name_fr := coalesce(nullif(btrim(p.name_fr), ''),
    case when p.number = 1 then '1ère' else p.number || 'ème' end || ' promotion' || coalesce(' de ' || nullif(coalesce(nullif(i.short_name, ''), i.name_fr), ''), ''));
  v_receipt := 'PM-' || to_char(v_at at time zone 'Africa/Nouakchott', 'YYMMDD') || '-' || lpad(nextval('public.payment_receipt_seq')::text, 5, '0');
  v_snapshot := jsonb_build_object(
    'receipt_number', v_receipt,
    'promotion_name_ar', v_name_ar, 'promotion_name_fr', v_name_fr, 'promotion_number', p.number,
    'rank', v_rank, 'rank_scope', v_scope,
    'specialty_ar', coalesce(sp.name, ''), 'specialty_fr', coalesce(nullif(sp.name_fr, ''), sp.name, ''),
    'full_name_ar', coalesce(nullif(g.full_name, ''), s.full_name, ''),
    'full_name_fr', coalesce(nullif(g.full_name_fr, ''), nullif(s.full_name_fr, ''), g.full_name, s.full_name, ''),
    'certificate_name', coalesce(nullif(g.certificate_name, ''), nullif(s.certificate_name, ''), ''),
    'sash_name', coalesce(nullif(g.sash_name, ''), nullif(s.sash_name, ''), ''),
    'registration_number', g.registration_number,
    'amount', new.amount, 'currency', coalesce(st.currency, 'MRU'),
    'is_cash', v_cash,
    'method_ar', case when v_cash then 'نقداً' else 'تحويل إلكتروني' end,
    'method_fr', case when v_cash then 'Espèces' else 'Transfert électronique' end,
    'wallet', case when v_cash then '' else coalesce(b.bank_name, '') || case when coalesce(b.account_number, '') <> '' then ' — ' || b.account_number else '' end end,
    'confirmed_at', v_at,
    'date_local', to_char(v_at at time zone 'Africa/Nouakchott', 'DD/MM/YYYY'),
    'time_local', to_char(v_at at time zone 'Africa/Nouakchott', 'HH24:MI:SS'),
    'timezone', 'Africa/Nouakchott');
  insert into public.payment_invoices(promotion_id, account_id, request_id, user_id, receipt_number, amount, currency, is_cash, snapshot, confirmed_at, issued_by)
    values (new.promotion_id, new.account_id, new.id, g.user_id, v_receipt, new.amount, coalesce(st.currency, 'MRU'), v_cash, v_snapshot, v_at, new.reviewed_by)
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists zzz_issue_payment_invoice on public.subscription_requests;
create trigger zzz_issue_payment_invoice after update of status on public.subscription_requests
  for each row execute function public.issue_payment_invoice();

create or replace function public.list_promotion_payment_invoices(_promotion_id uuid, _limit integer default 100)
returns table(id uuid, receipt_number text, confirmed_at timestamptz, amount numeric, currency text, is_cash boolean, full_name text, registration_number text, resent_count integer)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not public.mp_feature_admin(_promotion_id, array['finance','super_admin']) then raise exception 'FORBIDDEN'; end if;
  return query
    select i.id, i.receipt_number, i.confirmed_at, i.amount, i.currency, i.is_cash,
           coalesce(nullif(i.snapshot->>'full_name_ar', ''), i.snapshot->>'full_name_fr'), i.snapshot->>'registration_number', i.resent_count
    from public.payment_invoices i where i.promotion_id = _promotion_id
    order by i.confirmed_at desc limit greatest(1, least(coalesce(_limit, 100), 500));
end $$;

create or replace function public.resend_payment_invoice(_invoice_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v public.payment_invoices;
begin
  select * into v from public.payment_invoices where id = _invoice_id;
  if not found then raise exception 'INVOICE_NOT_FOUND'; end if;
  if not public.mp_feature_admin(v.promotion_id, array['finance','super_admin']) then raise exception 'FORBIDDEN'; end if;
  if v.user_id is null then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  insert into public.graduate_notifications(promotion_id, user_id, title, body, url)
    values (v.promotion_id, v.user_id, 'نسخة من فاتورتك', 'أُعيد إرسال فاتورتك رقم ' || v.receipt_number || '. افتحها للعرض أو التنزيل أو الطباعة.', '?graduate=1&invoice=' || v.id::text);
  update public.payment_invoices set resent_count = resent_count + 1, last_resent_at = now() where id = v.id;
  return jsonb_build_object('ok', true, 'user_id', v.user_id, 'promotion_id', v.promotion_id, 'receipt_number', v.receipt_number);
end $$;

-- دفع نقدي: المشرف الرئيسي فقط، بشرط وجود حساب للخريج، ويمرّ عبر نفس مسار القبول (عضوية + ترتيب + فاتورة + إشعار)
create or replace function public.platform_confirm_cash_payment(_promotion_id uuid, _registration text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare g public.graduate_accounts; v_n integer; v_req uuid; v_inv public.payment_invoices;
begin
  if auth.uid() is null or not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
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

revoke all on function public.platform_confirm_cash_payment(uuid,text), public.resend_payment_invoice(uuid), public.list_promotion_payment_invoices(uuid,integer) from public, anon;
grant execute on function public.platform_confirm_cash_payment(uuid,text), public.resend_payment_invoice(uuid), public.list_promotion_payment_invoices(uuid,integer) to authenticated;

commit;
-- ملاحظة: الدوال payment_invoice_issue_for_request و ensure_payment_invoice (إصدار/تعويض فاتورة طلب
-- مقبول سابقاً) ودالة review_subscription_request المحدّثة (إشعار التأكيد مع رقم الوصل ورابط الفاتورة)
-- معرّفة في قاعدة البيانات الحية؛ انظر تعريفاتها هناك أو عبر pg_get_functiondef.
