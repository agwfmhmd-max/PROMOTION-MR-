-- تغيير بريد خريج بواسطة المشرف الرئيسي دون المساس ببقية بياناته (يبقى user_id نفسه).
-- طُبّق على المشروع مباشرة؛ نص الدوال الكامل محفوظ في سجل migrations باسم graduate_email_change_by_platform_admin.
create table if not exists public.graduate_email_changes (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  account_id uuid not null references public.graduate_accounts(id) on delete cascade,
  user_id uuid not null,
  old_email text not null,
  new_email text not null,
  changed_by uuid,
  password_revoked boolean not null default false,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists graduate_email_changes_account_idx on public.graduate_email_changes(account_id, created_at desc);
alter table public.graduate_email_changes enable row level security;
drop policy if exists graduate_email_changes_platform_select on public.graduate_email_changes;
create policy graduate_email_changes_platform_select on public.graduate_email_changes
  for select to authenticated using (public.is_platform_admin());
-- الدوال: svc_prepare_graduate_email_change / svc_finish_graduate_email_change /
-- svc_mark_graduate_email_change_verified وتعديل svc_request_graduate_password_reset و
-- svc_graduate_password_reset_status (إلزام رمز البريد بعد تغيير البريد). راجع سجل migrations في Supabase.
