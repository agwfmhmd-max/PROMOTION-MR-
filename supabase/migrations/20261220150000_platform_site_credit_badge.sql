-- شارة المطوّر (MDA) في التذييل: إعداد عام واحد يضبطه المشرف الرئيسي فقط (واتساب أو رابط أو بلا رابط)
create table if not exists public.platform_site_credit (
  id boolean primary key default true check (id),
  label text not null default 'MDA',
  mode text not null default 'whatsapp' check (mode in ('whatsapp','url','none')),
  whatsapp text,
  url text,
  updated_at timestamptz not null default now()
);
alter table public.platform_site_credit enable row level security;
revoke all on public.platform_site_credit from anon, authenticated;

insert into public.platform_site_credit (id, label, mode, whatsapp, url)
values (true, 'MDA', 'whatsapp', '22220479962', null)
on conflict (id) do nothing;

create or replace function public.get_site_credit()
returns table(label text, mode text, whatsapp text, url text)
language sql stable security definer set search_path = public as $$
  select c.label, c.mode, c.whatsapp, c.url from public.platform_site_credit c where c.id;
$$;
revoke execute on function public.get_site_credit() from public;
grant execute on function public.get_site_credit() to anon, authenticated, service_role;

create or replace function public.platform_set_site_credit(_label text, _mode text, _whatsapp text, _url text)
returns void language plpgsql security definer set search_path = public as $$
declare v_label text := btrim(coalesce(_label,'')); v_wa text := regexp_replace(coalesce(_whatsapp,''), '[^0-9]', '', 'g'); v_url text := btrim(coalesce(_url,''));
begin
  if not public.is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  if char_length(v_label) < 1 or char_length(v_label) > 16 then raise exception 'INVALID_LABEL'; end if;
  if _mode not in ('whatsapp','url','none') then raise exception 'INVALID_MODE'; end if;
  if _mode = 'whatsapp' and (char_length(v_wa) < 7 or char_length(v_wa) > 15) then raise exception 'INVALID_WHATSAPP'; end if;
  if _mode = 'url' and (v_url !~* '^https?://[^\s]+$' or char_length(v_url) > 500) then raise exception 'INVALID_URL'; end if;
  insert into public.platform_site_credit (id, label, mode, whatsapp, url, updated_at)
  values (true, v_label, _mode, nullif(v_wa,''), nullif(v_url,''), now())
  on conflict (id) do update set label = excluded.label, mode = excluded.mode, whatsapp = excluded.whatsapp, url = excluded.url, updated_at = now();
end $$;
revoke execute on function public.platform_set_site_credit(text, text, text, text) from public, anon;
grant execute on function public.platform_set_site_credit(text, text, text, text) to authenticated, service_role;

drop trigger if exists zz_log_site_credit on public.platform_site_credit;
create trigger zz_log_site_credit after update on public.platform_site_credit for each row execute function public.log_activity();
