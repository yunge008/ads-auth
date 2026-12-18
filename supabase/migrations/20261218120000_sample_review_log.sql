-- 申样审核：批样记录（1218.682，负责人 2026-12-18：批样通过的单也留在缓存，截止列显示「已通过」+ 副行操作人、时间；已拒绝同理）
-- 表 sample_review_log：本系统每审一张申样单记一行（outreach-sample-review 写，操作人 = 登录账号名）。
--   本系统目前只允许 APPROVE（1215.629），REJECTED 预留；在 TikTok 后台直接审的单不经本系统，记不到操作人。
-- 缓存读完替换时（sample_cache_append），3 天内审过的单从旧数据带过来继续显示；页面读缓存时一并返回这些记录。
-- 必须在 20261218100000_sample_review_cache.sql 之后跑（替换其中的 sample_cache_append）。

create table if not exists public.sample_review_log (
  application_id text primary key,
  shop_id text not null,
  result text not null check (result in ('APPROVED', 'REJECTED')),
  operator text,
  reviewed_at timestamptz not null default now()
);
create index if not exists sample_review_log_shop on public.sample_review_log (shop_id, reviewed_at);
alter table public.sample_review_log enable row level security;
revoke all on public.sample_review_log from anon, authenticated;

create or replace function public.sample_cache_append(
  p_shop text, p_run text, p_reset boolean, p_columns jsonb, p_rows jsonb, p_errors jsonb, p_missing jsonb, p_cursor jsonb
) returns boolean
language plpgsql as $$
declare cur text;
begin
  insert into public.sample_review_cache(shop_id) values (p_shop) on conflict (shop_id) do nothing;
  select next_run into cur from public.sample_review_cache where shop_id = p_shop for update;
  if p_reset then
    update public.sample_review_cache set next_run = p_run, next_rows = coalesce(p_rows, '[]'::jsonb),
      next_errors = coalesce(p_errors, '[]'::jsonb), next_missing = coalesce(p_missing, '[]'::jsonb),
      next_cursor = p_cursor, next_updated_at = now()
     where shop_id = p_shop;
  elsif cur is distinct from p_run then
    return false;
  else
    update public.sample_review_cache set next_rows = coalesce(next_rows, '[]'::jsonb) || coalesce(p_rows, '[]'::jsonb),
      next_errors = coalesce(next_errors, '[]'::jsonb) || coalesce(p_errors, '[]'::jsonb),
      next_missing = (select coalesce(jsonb_agg(distinct v), '[]'::jsonb) from jsonb_array_elements(coalesce(next_missing, '[]'::jsonb) || coalesce(p_missing, '[]'::jsonb)) v),
      next_cursor = p_cursor, next_updated_at = now()
     where shop_id = p_shop;
  end if;
  if p_cursor is null then
    -- 1218.682：读完替换时，把 3 天内在本系统审过（已通过 / 已拒绝）、新一份里已没有的申样单从旧数据带过来（不再是待审，接口查不到了）
    update public.sample_review_cache c set columns = p_columns,
      rows = c.next_rows || coalesce((
        select jsonb_agg(r order by i) from jsonb_array_elements(c.rows) with ordinality t(r, i)
         where (r->>0) in (select l.application_id from public.sample_review_log l where l.shop_id = p_shop and l.reviewed_at > now() - interval '3 days')
           and not exists (select 1 from jsonb_array_elements(c.next_rows) n where n->>0 = r->>0)
      ), '[]'::jsonb),
      errors = next_errors, missing_currencies = next_missing,
      fetched_at = now(), source = p_run, next_run = null, next_rows = null, next_errors = null, next_missing = null,
      next_cursor = null, next_updated_at = null, lock_until = null, last_error = null, last_attempt_at = now()
     where c.shop_id = p_shop;
  elsif p_run like 'cron:%' then
    update public.sample_review_cache set lock_until = null where shop_id = p_shop;
  end if;
  return true;
end $$;

revoke execute on function public.sample_cache_append(text, text, boolean, jsonb, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.sample_cache_append(text, text, boolean, jsonb, jsonb, jsonb, jsonb, jsonb) to service_role;
