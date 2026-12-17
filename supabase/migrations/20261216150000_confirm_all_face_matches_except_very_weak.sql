-- Developer: Mohamed Dah Agove
-- سياسة التطابق: تُؤكَّد كل التطابقات تلقائياً إلا الضعيف جداً.
--   مسافة <= 0.62  : مؤكَّد (بلا اشتراط فارق عن ثاني أقرب خريج)
--   0.62 – 0.70    : ضعيف جداً → مراجعة يدوية
--   > 0.70         : بلا تطابق
do $mig$
declare d text; d2 text;
begin
  select pg_get_functiondef('public.record_graduation_photo(uuid,uuid,text,text,bigint,integer,integer,jsonb)'::regprocedure) into d;
  d2 := replace(d, 'v_best > 0.65', 'v_best > 0.70');
  d2 := replace(d2, 'v_best <= 0.50 and (v_second is null or v_second - v_best >= 0.06)', 'v_best <= 0.62');
  if position('v_best > 0.70' in d2) = 0 or position('v_best <= 0.62' in d2) = 0 then
    raise exception 'FACE_MATCH_POLICY_REWRITE_FAILED';
  end if;
  if d2 <> d then execute d2; end if;
end $mig$;

-- تحويل ما سبق تسجيله كـ «مراجعة» وهو غير ضعيف جداً إلى «مؤكَّد»
update public.graduation_photo_matches set status = 'confirmed'
 where status = 'review' and distance <= 0.62;
update public.graduation_photo_face_detections set match_state = 'confirmed'
 where match_state = 'review' and distance <= 0.62;
update public.graduation_photos p set status = case
    when exists (select 1 from public.graduation_photo_matches m where m.photo_id = p.id and m.status = 'review') then 'needs_review'
    when exists (select 1 from public.graduation_photo_matches m where m.photo_id = p.id and m.status = 'confirmed') then 'matched'
    else p.status end
 where p.status = 'needs_review';
