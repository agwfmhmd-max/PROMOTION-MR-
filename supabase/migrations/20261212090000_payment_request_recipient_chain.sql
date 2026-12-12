-- طلب دفع جديد: مسؤول المالية ← (إن لم يوجد) رئيس الدفعة ← (إن لم يوجد) المشرف الرئيسي
create or replace function public.notify_finance_on_subscription_request()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text; v_reg text; v_title text; v_body text;
begin
  select coalesce(ga.full_name,'خريج'), coalesce(ga.registration_number,'')
    into v_name, v_reg from public.graduate_accounts ga where ga.id = new.account_id;
  v_title := 'طلب اشتراك مالي جديد';
  v_body := 'أرسل '||v_name||' طلب اشتراك جديد'||case when v_reg<>'' then ' — رقم التسجيل '||v_reg else '' end||'. يرجى التحقق من إثبات الدفع.';
  insert into public.graduate_notifications(promotion_id,user_id,title,body,url)
  select new.promotion_id, r.user_id, v_title, v_body, '?graduate=1'
  from (
    select ps.user_id from public.promotion_staff ps
     where ps.promotion_id = new.promotion_id and ps.role = 'finance' and ps.is_active
    union
    select a.user_id from public.admins a
     where a.role = 'super_admin' and a.is_platform is not true and coalesce(a.is_active,true)
       and a.promotion_id = new.promotion_id
       and not exists (select 1 from public.promotion_staff ps2 where ps2.promotion_id = new.promotion_id and ps2.role = 'finance' and ps2.is_active)
    union
    select a.user_id from public.admins a
     where a.is_platform and coalesce(a.is_active,true)
       and not exists (select 1 from public.promotion_staff ps3 where ps3.promotion_id = new.promotion_id and ps3.role = 'finance' and ps3.is_active)
       and not exists (select 1 from public.admins h where h.promotion_id = new.promotion_id and h.role = 'super_admin' and h.is_platform is not true and coalesce(h.is_active,true))
  ) r where r.user_id is not null;
  return new;
end $$;
