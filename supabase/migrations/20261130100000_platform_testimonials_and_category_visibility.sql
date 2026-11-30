begin;

alter table public.settings
  add column if not exists show_category_a boolean not null default true,
  add column if not exists show_category_b boolean not null default true,
  add column if not exists show_category_c boolean not null default true,
  add column if not exists show_category_d boolean not null default true;

create table if not exists public.platform_testimonials (
  id uuid primary key default gen_random_uuid(),
  author_name text not null check (length(btrim(author_name)) between 1 and 160),
  quote_ar text,
  quote_fr text,
  image_url text,
  publish_at timestamptz not null default now(),
  hide_at timestamptz,
  is_visible boolean not null default true,
  sort_order integer not null default 0,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (nullif(btrim(coalesce(quote_ar,'')), '') is not null or nullif(btrim(coalesce(quote_fr,'')), '') is not null),
  check (hide_at is null or hide_at > publish_at),
  check (image_url is null or length(btrim(image_url)) <= 2048)
);

create index if not exists platform_testimonials_schedule_idx
  on public.platform_testimonials (is_visible, publish_at, hide_at, sort_order, created_at);

alter table public.platform_testimonials enable row level security;
drop policy if exists platform_testimonials_public_read on public.platform_testimonials;
create policy platform_testimonials_public_read on public.platform_testimonials
  for select to anon, authenticated
  using (is_visible and now() >= publish_at and (hide_at is null or now() < hide_at));

grant select on public.platform_testimonials to anon, authenticated;

create or replace function public.get_public_testimonials()
returns table(id uuid, author_name text, quote_ar text, quote_fr text, image_url text, publish_at timestamptz, hide_at timestamptz)
language sql stable security definer set search_path = public as $$
  select id, author_name, quote_ar, quote_fr, image_url, publish_at, hide_at
  from public.platform_testimonials
  where is_visible and now() >= publish_at and (hide_at is null or now() < hide_at)
  order by sort_order asc, publish_at desc, created_at desc;
$$;
revoke all on function public.get_public_testimonials() from public;
grant execute on function public.get_public_testimonials() to anon, authenticated;

create or replace function public.platform_list_testimonials()
returns setof public.platform_testimonials
language sql stable security definer set search_path = public as $$
  select * from public.platform_testimonials
  where public.is_platform_admin()
  order by sort_order asc, publish_at desc, created_at desc;
$$;
revoke all on function public.platform_list_testimonials() from public;
grant execute on function public.platform_list_testimonials() to authenticated;

create or replace function public.platform_save_testimonial(
  _id uuid default null,
  _author_name text default null,
  _quote_ar text default null,
  _quote_fr text default null,
  _image_url text default null,
  _publish_at timestamptz default now(),
  _hide_at timestamptz default null,
  _is_visible boolean default true,
  _sort_order integer default 0
)
returns public.platform_testimonials
language plpgsql security definer set search_path = public as $$
declare v public.platform_testimonials;
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  if length(btrim(coalesce(_author_name,''))) < 1 then raise exception 'AUTHOR_REQUIRED'; end if;
  if nullif(btrim(coalesce(_quote_ar,'')), '') is null and nullif(btrim(coalesce(_quote_fr,'')), '') is null then raise exception 'QUOTE_REQUIRED'; end if;
  if _hide_at is not null and _hide_at <= coalesce(_publish_at, now()) then raise exception 'INVALID_TESTIMONIAL_SCHEDULE'; end if;
  insert into public.platform_testimonials(author_name,quote_ar,quote_fr,image_url,publish_at,hide_at,is_visible,sort_order,created_by,updated_at)
  values(left(btrim(_author_name),160),nullif(btrim(_quote_ar),''),nullif(btrim(_quote_fr),''),nullif(btrim(_image_url),''),coalesce(_publish_at,now()),_hide_at,coalesce(_is_visible,true),coalesce(_sort_order,0),auth.uid(),now())
  on conflict (id) do update set author_name=excluded.author_name,quote_ar=excluded.quote_ar,quote_fr=excluded.quote_fr,image_url=excluded.image_url,publish_at=excluded.publish_at,hide_at=excluded.hide_at,is_visible=excluded.is_visible,sort_order=excluded.sort_order,updated_at=now()
  returning * into v;
  return v;
end;
$$;
revoke all on function public.platform_save_testimonial(uuid,text,text,text,text,timestamptz,timestamptz,boolean,integer) from public;
grant execute on function public.platform_save_testimonial(uuid,text,text,text,text,timestamptz,timestamptz,boolean,integer) to authenticated;

create or replace function public.platform_delete_testimonial(_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  delete from public.platform_testimonials where id = _id;
end;
$$;
revoke all on function public.platform_delete_testimonial(uuid) from public;
grant execute on function public.platform_delete_testimonial(uuid) to authenticated;

create or replace function public.platform_update_category_visibility(_promotion_id uuid, _category text, _visible boolean)
returns public.settings language plpgsql security definer set search_path = public as $$
declare v public.settings; c text := upper(btrim(coalesce(_category,'')));
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  if c not in ('A','B','C','D') or _visible is null then raise exception 'INVALID_CATEGORY_VISIBILITY'; end if;
  insert into public.settings(promotion_id) values (_promotion_id) on conflict (promotion_id) do nothing;
  execute format('update public.settings set show_category_%s = $1, updated_at = now() where promotion_id = $2 returning *', lower(c)) using _visible, _promotion_id into v;
  if v.id is null then raise exception 'PROMOTION_NOT_FOUND'; end if;
  return v;
end;
$$;
revoke all on function public.platform_update_category_visibility(uuid,text,boolean) from public;
grant execute on function public.platform_update_category_visibility(uuid,text,boolean) to authenticated;

commit;

-- Final server-side guard: a search is never executed for a value that does not
-- match the registration format of the active promotion.
drop function if exists public.search_student(text);
create function public.search_student(_reg text)
returns table(full_name text, full_name_fr text, registration_number text, phone text, sash_name text, specialty_name text, specialty_name_fr text, order_index integer, category text)
language sql stable security definer set search_path = public as $$
  select st.full_name, st.full_name_fr, st.registration_number, st.phone, st.sash_name,
         sp.name, sp.name_fr, st.payment_order_index,
         public.student_category(st.payment_order_index, st.promotion_id)
  from public.students st
  join public.specialties sp on sp.id = st.specialty_id and sp.promotion_id = st.promotion_id
  join public.promotions p on p.id = st.promotion_id
  where upper(btrim(_reg)) ~ public.registration_mask_regex(p.registration_mask)
    and upper(btrim(st.registration_number)) = upper(btrim(_reg))
    and st.payment_order_index is not null
    and public.mp_can_read(st.promotion_id)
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
