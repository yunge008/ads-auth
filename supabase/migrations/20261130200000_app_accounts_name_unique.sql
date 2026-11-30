-- 登录改为「用户名 + 密码」一起校验（负责人 2026-11-30）：用户名唯一，密码允许重复。
-- ① 去掉 passcode_hash 唯一约束（原来两个账号不能同密码，新增账号报 app_accounts_passcode_hash_key）
-- ② 用户名加唯一约束（_shared/auth.ts 按用户名取唯一一行再比密码）
-- 已有重名账号时 ② 会失败并列出重名，先在账号管理里改名再重跑。
do $$
declare dup text;
begin
  select string_agg(name, '、') into dup
  from (select name from public.app_accounts group by name having count(*) > 1) d;
  if dup is not null then
    raise exception '存在重名账号：%，请先改名再执行', dup;
  end if;
end $$;

alter table public.app_accounts drop constraint if exists app_accounts_passcode_hash_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.app_accounts'::regclass and conname = 'app_accounts_name_key'
  ) then
    alter table public.app_accounts add constraint app_accounts_name_key unique (name);
  end if;
end $$;
