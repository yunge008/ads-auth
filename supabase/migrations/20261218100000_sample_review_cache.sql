-- 申样审核服务器缓存 + 每天早晨预拉（1218.679，负责人 2026-12-18：缓存 1 天，除非手动重新读取；21:00–08:00 间定时预拉，前台直接显示）
--
-- 表 sample_review_cache：每店一行，存 tts-export(kind=samples, PENDING) 读完整的一份（columns + rows，与页面读取的分片格式相同）。
--   next_*：正在读的一份（分片追加），读完才替换 rows，页面永远看不到半份数据。
--   next_run：'cron:YYYY-MM-DD'（定时）或 'manual:随机'（页面「重新读取」）；手动读取会接管定时正在读的那份。
--   lock_until：定时每步认领一个店铺 3 分钟，防止两步重叠时同一页读两遍。
-- 定时 sample-cache-prefetch：新加坡 07:10–07:58 每 2 分钟（UTC 23:10–23:58），落在 06:00–09:00 已唤醒窗口，
--   07:00 归因快照之后（API_RATE_LIMITS §0 A7）；每步最多 3 家店并行各读一片（约 50 条申样），今天（新加坡日期）已读完的店跳过。
-- 体量：每条申样一行约 1–3KB（含建联表明细 / 达人详情 JSON），每店几十到几百条，全部店铺估 < 10MB，每天覆盖不增长。

create table if not exists public.sample_review_cache (
  shop_id text primary key,
  columns jsonb not null default '[]'::jsonb,
  rows jsonb not null default '[]'::jsonb,
  errors jsonb not null default '[]'::jsonb,
  missing_currencies jsonb not null default '[]'::jsonb,
  fetched_at timestamptz,
  source text,
  next_run text,
  next_rows jsonb,
  next_errors jsonb,
  next_missing jsonb,
  next_cursor jsonb,
  next_updated_at timestamptz,
  lock_until timestamptz,
  last_error text,
  last_attempt_at timestamptz
);
alter table public.sample_review_cache enable row level security;
revoke all on public.sample_review_cache from anon, authenticated;

-- 认领：定时每步调用；被别的步锁着返回空
create or replace function public.sample_cache_claim(p_shop text)
returns table(next_run text, next_cursor jsonb)
language sql as $$
  insert into public.sample_review_cache(shop_id) values (p_shop) on conflict (shop_id) do nothing;
  update public.sample_review_cache c set lock_until = now() + interval '3 minutes'
   where c.shop_id = p_shop and (c.lock_until is null or c.lock_until < now())
  returning c.next_run, c.next_cursor;
$$;

-- 追加一片；p_reset = 这一份的第一片；p_cursor 为 null = 最后一片 → 替换正式数据。返回 false = 这份已被别的读取接管，丢弃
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
    update public.sample_review_cache set columns = p_columns, rows = next_rows, errors = next_errors, missing_currencies = next_missing,
      fetched_at = now(), source = p_run, next_run = null, next_rows = null, next_errors = null, next_missing = null,
      next_cursor = null, next_updated_at = null, lock_until = null, last_error = null, last_attempt_at = now()
     where shop_id = p_shop;
  elsif p_run like 'cron:%' then
    update public.sample_review_cache set lock_until = null where shop_id = p_shop;
  end if;
  return true;
end $$;

-- 读取失败（申样单 search 报错 / 店铺授权问题）：记原因，丢掉读了一半的那份，旧数据保留
create or replace function public.sample_cache_fail(p_shop text, p_error text)
returns void language sql as $$
  insert into public.sample_review_cache(shop_id) values (p_shop) on conflict (shop_id) do nothing;
  update public.sample_review_cache set last_error = left(p_error, 1000), last_attempt_at = now(), lock_until = null,
    next_run = null, next_rows = null, next_errors = null, next_missing = null, next_cursor = null, next_updated_at = null
   where shop_id = p_shop;
$$;

-- 批样通过后从缓存去掉这些申样单（rows 每行第 1 列 = 申样单 ID）
create or replace function public.sample_cache_drop(p_shop text, p_ids text[])
returns void language sql as $$
  update public.sample_review_cache
     set rows = (select coalesce(jsonb_agg(r order by i), '[]'::jsonb) from jsonb_array_elements(rows) with ordinality t(r, i) where not ((r->>0) = any(p_ids)))
   where shop_id = p_shop;
$$;

revoke execute on function public.sample_cache_claim(text) from public, anon, authenticated;
revoke execute on function public.sample_cache_append(text, text, boolean, jsonb, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.sample_cache_fail(text, text) from public, anon, authenticated;
revoke execute on function public.sample_cache_drop(text, text[]) from public, anon, authenticated;
grant execute on function public.sample_cache_claim(text) to service_role;
grant execute on function public.sample_cache_append(text, text, boolean, jsonb, jsonb, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.sample_cache_fail(text, text) to service_role;
grant execute on function public.sample_cache_drop(text, text[]) to service_role;

-- 定时：复用 sample-digest-cron 路由（body mode=prefetch → 转调 tts-export samples_cache_step 一步）
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/sample-digest-cron';
begin
  if exists (select 1 from cron.job where jobname = 'sample-cache-prefetch') then
    perform cron.unschedule('sample-cache-prefetch');
  end if;
  perform cron.schedule('sample-cache-prefetch', '10-58/2 23 * * *',
    format('select public.cron_log_req(''sample-cache-prefetch'', net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{"mode":"prefetch"}''::jsonb, timeout_milliseconds := 170000));', url));
end $$;

select jobname, schedule, active from cron.job where jobname in ('sample-cache-prefetch', 'sample-digest');
-- 回退：select cron.unschedule('sample-cache-prefetch');（表留着不影响；页面在缓存缺失时照旧现读）
