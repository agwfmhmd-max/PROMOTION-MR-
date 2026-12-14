-- مطابقة وجوه أدق: كل وجه يُطابَق مع أقرب خريج؛ كل خريج يُسنَد لوجه واحد فقط في الصورة؛
-- التطابقات القوية تُؤكَّد مباشرة (وكل خريجي صورة الجماعة يستلمونها)؛ الضعيف جداً ينتظر المراجعة.
do $mig$
declare
  d text; d2 text; c int; e int;
  v_end text := E'    v_face_index := v_face_index + 1;\n  end loop;';
  v_tail text;
begin
  select pg_get_functiondef('public.record_graduation_photo(uuid,uuid,text,text,bigint,integer,integer,jsonb)'::regprocedure) into d;
  if position('v_cands' in d) > 0 then return; end if;
  d2 := replace(d, E'  v_unmatched integer := 0;\nbegin', E'  v_unmatched integer := 0;\n  v_cands jsonb := ''[]''::jsonb;\n  v_row jsonb;\n  v_claimed uuid[] := ''{}''::uuid[];\nbegin');
  if d2 = d then raise exception 'DECLARE_PATTERN_NOT_FOUND'; end if;
  c := position('    if v_best is null or v_best > 0.75 then' in d2);
  e := position(v_end in d2);
  if c = 0 or e = 0 or e < c then raise exception 'LOOP_PATTERN_NOT_FOUND c=% e=%', c, e; end if;
  v_tail := $t$    v_cands := v_cands || jsonb_build_array(jsonb_build_object('i', v_face_index, 'acc', v_best_account, 'best', v_best, 'second', v_second));
    v_face_index := v_face_index + 1;
  end loop;

  -- الأقوى أولاً؛ كل خريج يُسنَد لوجه واحد فقط داخل الصورة الواحدة (لا يظهر شخص مرتين)
  for v_row in select x.value from jsonb_array_elements(v_cands) x(value)
      order by (x.value->>'best')::double precision nulls last, (x.value->>'i')::integer loop
    v_face_index := (v_row->>'i')::integer;
    v_best := (v_row->>'best')::double precision;
    v_second := (v_row->>'second')::double precision;
    v_best_account := nullif(v_row->>'acc', '')::uuid;
    if v_best is null or v_best_account is null or v_best > 0.75 or v_best_account = any(v_claimed) then
      v_state := 'unmatched'; v_unmatched := v_unmatched + 1;
    elsif v_best <= 0.60 and (v_second is null or v_second - v_best >= 0.03) then
      v_state := 'confirmed'; v_confirmed := v_confirmed + 1;
    else
      v_state := 'review'; v_review := v_review + 1;
    end if;
    if v_state in ('confirmed','review') then v_claimed := v_claimed || v_best_account; end if;
    insert into public.graduation_photo_face_detections(promotion_id, photo_id, face_index, nearest_account_id, distance, match_state)
      values(_promotion_id, v_photo.id, v_face_index, case when v_state = 'unmatched' then null else v_best_account end, v_best, v_state)
      returning id into v_face_id;
    if v_state in ('confirmed','review') then
      insert into public.graduation_photo_matches(promotion_id, photo_id, account_id, face_detection_id, distance, status)
        values(_promotion_id, v_photo.id, v_best_account, v_face_id, v_best, v_state)
      on conflict (photo_id, account_id) do update set
        distance = least(public.graduation_photo_matches.distance, excluded.distance),
        status = case when public.graduation_photo_matches.status = 'confirmed' then 'confirmed' else excluded.status end,
        face_detection_id = case when excluded.distance < public.graduation_photo_matches.distance then excluded.face_detection_id else public.graduation_photo_matches.face_detection_id end;
    end if;
  end loop;$t$;
  d2 := substr(d2, 1, c - 1) || v_tail || substr(d2, e + length(v_end));
  execute d2;
end $mig$;
