begin;

-- Search is public within the signed tenant, not across all promotions. Apply this
-- scope before ORDER BY/LIMIT so duplicate registration numbers in other batches
-- cannot shadow the requested batch's student. Keep specialties optional: payment
-- and ranking, not a specialty join, determine search eligibility.
create or replace function public.search_student(_reg text)
returns table(full_name text, full_name_fr text, registration_number text, phone text, sash_name text, specialty_name text, specialty_name_fr text, order_index integer, category text)
language sql stable security definer set search_path = public as $$
  select st.full_name, st.full_name_fr, st.registration_number, st.phone, st.sash_name,
         sp.name, sp.name_fr, st.payment_order_index,
         public.student_category(st.payment_order_index, st.promotion_id)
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
        and r.status = 'approved'
    )
  order by st.payment_order_index, st.id
  limit 1;
$$;
revoke all on function public.search_student(text) from public;
grant execute on function public.search_student(text) to anon, authenticated;

commit;
