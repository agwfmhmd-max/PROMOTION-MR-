-- مسؤول المالية ورئيس الدفعة (بصلاحية ممنوحة) كانا يتلقيان STUDENT_EDIT_FIELDS_RESTRICTED
-- («لا يمكن تعديل هذه الحقول») عند قبول الدفع، لأن مراجعة الدفع تحدّث هاتف الطالب
-- ومشغّل guard_student_edit_scope لا يسمح بذلك لغير المشرف الرئيسي إلا بعلم promo.payment_review.
-- المطبَّق على Supabase: ترحيل fix_payment_review_student_phone_guard. هذا الملف idempotent.
do $$
declare d text; n text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'review_subscription_request';
  if d is null then raise exception 'review_subscription_request not found'; end if;
  if position('promo.payment_review' in d) > 0 then return; end if;
  n := regexp_replace(d,
    '(update public\.students set full_name=g\.full_name,[^;]*;)',
    E'perform set_config(''promo.payment_review'', ''1'', true);\n      \\1\n      perform set_config(''promo.payment_review'', '''', true);',
    'g');
  if n = d then raise exception 'review_subscription_request: patch anchor not found'; end if;
  execute n;
end $$;
