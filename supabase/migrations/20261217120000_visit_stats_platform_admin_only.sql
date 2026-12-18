-- Developer: Mohamed Dah Agove
-- مصدر ترحيل محفوظ للتوثيق والمراجعة؛ لا يُطبّق على Supabase ضمن هذه المهمة.
-- الإحصائيات (الزيارات) للمشرف الرئيسي فقط؛ رؤساء الدفعات لا يرونها لا في الواجهة ولا عبر الخادم.
create or replace function public.get_visit_stats(_from timestamptz, _to timestamptz, _tz text default 'UTC', _bucket text default 'day', _promo uuid default null)
returns table(day date, visits bigint, unique_visitors bigint)
language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if not public.is_platform_admin() then raise exception 'forbidden'; end if;
  if _bucket not in ('day','week','month') then _bucket := 'day'; end if;
  return query
    select date_trunc(_bucket, v.visited_at at time zone _tz)::date as d, count(*)::bigint, count(distinct v.visitor_id)::bigint
    from public.site_visits v
    where v.visited_at >= _from and v.visited_at < _to and (_promo is null or v.promotion_id = _promo)
    group by 1 order by 1;
end $function$;

create or replace function public.get_visit_totals(_from timestamptz, _to timestamptz, _promo uuid default null)
returns table(visits bigint, unique_visitors bigint)
language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if not public.is_platform_admin() then raise exception 'forbidden'; end if;
  return query
    select count(*)::bigint, count(distinct v.visitor_id)::bigint
    from public.site_visits v
    where v.visited_at >= _from and v.visited_at < _to and (_promo is null or v.promotion_id = _promo);
end $function$;

revoke execute on function public.get_visit_stats(timestamptz, timestamptz, text, text, uuid) from public, anon;
revoke execute on function public.get_visit_totals(timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.get_visit_stats(timestamptz, timestamptz, text, text, uuid) to authenticated;
grant execute on function public.get_visit_totals(timestamptz, timestamptz, uuid) to authenticated;

drop policy if exists "promotion managers read visits" on public.site_visits;
drop policy if exists "platform admins read visits" on public.site_visits;
create policy "platform admins read visits" on public.site_visits for select to authenticated using (public.is_platform_admin());
