-- Developer: Mohamed Dah Agove
-- 1) فئة الخريج في مساحته الشخصية (للمالك فقط، بعد تحديد ترتيب الدفع)
create or replace function public.get_my_graduate_category(_promotion_id uuid)
returns text language sql stable security definer set search_path=public as $$
  select public.student_category(s.payment_order_index, s.promotion_id)
  from public.graduate_accounts g
  join public.students s on s.id=g.student_id and s.promotion_id=g.promotion_id
  where g.user_id=auth.uid() and g.promotion_id=_promotion_id and s.payment_order_index is not null
  limit 1;
$$;
revoke all on function public.get_my_graduate_category(uuid) from public, anon;
grant execute on function public.get_my_graduate_category(uuid) to authenticated, service_role;

-- 2) تطابق وجوه شبه دقيق: تأكيد تلقائي فقط عند مسافة <= 0.50 وفارق >= 0.06 عن ثاني أقرب خريج؛
--    بين 0.50 و0.65 مراجعة يدوية؛ فوق 0.65 بلا تطابق.
do $mig$
declare d text; d2 text;
begin
  select pg_get_functiondef('public.record_graduation_photo(uuid,uuid,text,text,bigint,integer,integer,jsonb)'::regprocedure) into d;
  d2 := replace(d, 'v_best > 0.75', 'v_best > 0.65');
  d2 := replace(d2, 'v_best <= 0.60 and (v_second is null or v_second - v_best >= 0.03)', 'v_best <= 0.50 and (v_second is null or v_second - v_best >= 0.06)');
  if d2 = d then return; end if;
  execute d2;
end $mig$;
