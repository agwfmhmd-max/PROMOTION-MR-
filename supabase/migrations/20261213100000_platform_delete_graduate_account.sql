-- حذف حساب خريج بواسطة المشرف الرئيسي. طُبّق على المشروع مباشرة؛ النص الكامل في سجل migrations باسم platform_delete_graduate_account.
-- الدوال: mp_release_user_references (ينقل نسبة السجلات التي تمنع حذف المستخدم إلى المشرف الرئيسي أو يفرّغها)،
-- svc_prepare_graduate_account_deletion، وجدول deleted_graduate_accounts_log لسجل عمليات الحذف.
create table if not exists public.deleted_graduate_accounts_log (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null,
  registration_number text not null,
  full_name text,
  email text,
  deleted_by uuid,
  deleted_at timestamptz not null default now()
);
alter table public.deleted_graduate_accounts_log enable row level security;
