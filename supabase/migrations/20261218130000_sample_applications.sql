-- 申样单落库（1218.685，负责人 2026-12-18：批样记录要落数据库、样品申请列表也在数据库，批样 = 改申样单的状态列；已拒绝读 TikTok 后台）
-- 取代 20261218120000_sample_review_log.sql（那份不用跑；跑过也没关系，本文件把记录搬过来再删表）。
-- 必须在 20261218100000_sample_review_cache.sql 之后跑。
--
-- 表 sample_applications：一张申样单一行，application_id 唯一。
--   status       = TikTok 状态原值：PENDING 待审 / AWAITING_SHIPMENT 已批待发 / REJECT_CANCELLED 卖家拒绝 / OVERDUE_CANCELLED 过期 /
--                  WITHDRAW_CANCELLED 达人撤回 / SHIPPED / CONTENT_PENDING / COMPLETED …（接口文档 Search Sample Applications）
--   review_*     = 审核记录：网页批样写「网页 + 操作人」；在 TikTok 后台审的，读状态时补「TikTok后台」（接口不返回审核人）
--   row          = 页面显示的一行（tts-export SAMPLE_COLUMNS 顺序）；离开待审 30 天后清空，状态与审核记录永久保留
-- 例：08:00 读到 A1 待审 → 插入 status=PENDING；09:00 网页批 A1 → status=AWAITING_SHIPMENT、review_result=APPROVED、reviewed_by=张三；
--     A2 在 TikTok 后台被拒 → 下一次读完待审列表时 A2 不在列表里 → 按 ID 回查 → status=REJECT_CANCELLED、review_result=REJECTED、review_via=TikTok后台。
-- sample_review_cache 只留每店读取进度（读取时间、错误、分片游标），申样单数据不再放 jsonb。
-- 体量：每条申样单 1–3KB（row），只有近 30 天的带 row；其余每行约 200B。

create table if not exists public.sample_applications (
  application_id text primary key,
  shop_id text not null,
  status text not null,
  status_time timestamptz,
  approve_deadline timestamptz,
  creator_handle text,
  product_id text,
  sku_id text,
  row jsonb,
  review_result text check (review_result in ('APPROVED', 'REJECTED')),
  reviewed_by text,
  reviewed_at timestamptz,
  review_via text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_run text
);
create index if not exists sample_applications_shop_status on public.sample_applications (shop_id, status);
create index if not exists sample_applications_shop_reviewed on public.sample_applications (shop_id, reviewed_at);
alter table public.sample_applications enable row level security;
revoke all on public.sample_applications from anon, authenticated;

-- 20261218120000 跑过的话：审核记录搬过来，删旧表
do $$
begin
  if to_regclass('public.sample_review_log') is not null then
    insert into public.sample_applications(application_id, shop_id, status, status_time, review_result, reviewed_by, reviewed_at, review_via)
    select application_id, shop_id, case when result = 'APPROVED' then 'AWAITING_SHIPMENT' else 'REJECT_CANCELLED' end, reviewed_at, result, operator, reviewed_at, '网页'
      from public.sample_review_log
    on conflict (application_id) do update set review_result = excluded.review_result, reviewed_by = excluded.reviewed_by,
      reviewed_at = excluded.reviewed_at, review_via = excluded.review_via;
    drop table public.sample_review_log;
  end if;
end $$;

-- 旧 jsonb 缓存列与「批样后删行」函数不再用
drop function if exists public.sample_cache_drop(text, text[]);
alter table public.sample_review_cache drop column if exists rows, drop column if exists next_rows;

-- 追加一片：申样单逐条写进 sample_applications（同一张单覆盖显示行），sample_review_cache 只记进度。
-- p_reset = 这一份的第一片；p_cursor 为 null = 最后一片 → 记读取完成。返回 false = 这份已被别的读取接管，丢弃。
create or replace function public.sample_cache_append(
  p_shop text, p_run text, p_reset boolean, p_columns jsonb, p_rows jsonb, p_errors jsonb, p_missing jsonb, p_cursor jsonb
) returns boolean
language plpgsql as $$
declare
  cur text;
  i_st int; i_h int; i_p int; i_s int; i_dl int;
begin
  insert into public.sample_review_cache(shop_id) values (p_shop) on conflict (shop_id) do nothing;
  select next_run into cur from public.sample_review_cache where shop_id = p_shop for update;
  if not p_reset and cur is distinct from p_run then
    return false;
  end if;
  select max(i) filter (where c = '申请状态') - 1, max(i) filter (where c = '达人用户名') - 1, max(i) filter (where c = '商品 ID') - 1,
         max(i) filter (where c = 'SKU ID') - 1, max(i) filter (where c = '审核截止戳') - 1
    into i_st, i_h, i_p, i_s, i_dl
    from jsonb_array_elements_text(p_columns) with ordinality t(c, i);
  insert into public.sample_applications as a (application_id, shop_id, status, approve_deadline, creator_handle, product_id, sku_id, row, last_seen_at, last_run)
  select distinct on (r->>0) r->>0, p_shop, coalesce(nullif(r->>i_st, ''), 'PENDING'),
         case when (r->>i_dl) ~ '^\d+(\.0+)?$' then to_timestamp((r->>i_dl)::numeric) end,
         lower(r->>i_h), r->>i_p, r->>i_s, r, now(), p_run
    from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
   where coalesce(r->>0, '') <> ''
  on conflict (application_id) do update set
    row = excluded.row, approve_deadline = excluded.approve_deadline, creator_handle = excluded.creator_handle,
    product_id = excluded.product_id, sku_id = excluded.sku_id, last_seen_at = now(), last_run = excluded.last_run,
    -- 网页刚批过（30 分钟内）而 TikTok 待审列表还没更新：保留已批状态
    status = case when a.review_result is not null and a.reviewed_at > now() - interval '30 minutes' then a.status else excluded.status end,
    status_time = case when a.status is distinct from excluded.status and not (a.review_result is not null and a.reviewed_at > now() - interval '30 minutes')
                       then now() else a.status_time end;
  if p_reset then
    update public.sample_review_cache set next_run = p_run, next_errors = coalesce(p_errors, '[]'::jsonb), next_missing = coalesce(p_missing, '[]'::jsonb),
      next_cursor = p_cursor, next_updated_at = now()
     where shop_id = p_shop;
  else
    update public.sample_review_cache set next_errors = coalesce(next_errors, '[]'::jsonb) || coalesce(p_errors, '[]'::jsonb),
      next_missing = (select coalesce(jsonb_agg(distinct v), '[]'::jsonb) from jsonb_array_elements(coalesce(next_missing, '[]'::jsonb) || coalesce(p_missing, '[]'::jsonb)) v),
      next_cursor = p_cursor, next_updated_at = now()
     where shop_id = p_shop;
  end if;
  if p_cursor is null then
    update public.sample_review_cache set columns = p_columns, errors = next_errors, missing_currencies = next_missing,
      fetched_at = now(), source = p_run, next_run = null, next_errors = null, next_missing = null,
      next_cursor = null, next_updated_at = null, lock_until = null, last_error = null, last_attempt_at = now()
     where shop_id = p_shop;
    -- 离开待审 30 天的单清掉显示行（状态、审核人、时间保留）
    update public.sample_applications set row = null
     where shop_id = p_shop and status <> 'PENDING' and row is not null
       and coalesce(reviewed_at, status_time, last_seen_at) < now() - interval '30 days';
  elsif p_run like 'cron:%' then
    update public.sample_review_cache set lock_until = null where shop_id = p_shop;
  end if;
  return true;
end $$;

-- 读取失败：记原因，丢掉读了一半的进度（已写进 sample_applications 的单照常保留，下次读取覆盖）
create or replace function public.sample_cache_fail(p_shop text, p_error text)
returns void language sql as $$
  insert into public.sample_review_cache(shop_id) values (p_shop) on conflict (shop_id) do nothing;
  update public.sample_review_cache set last_error = left(p_error, 1000), last_attempt_at = now(), lock_until = null,
    next_run = null, next_errors = null, next_missing = null, next_cursor = null, next_updated_at = null
   where shop_id = p_shop;
$$;

-- 读完一份后：库里还是待审、但这次没读到的单（在 TikTok 后台审了 / 过期 / 达人撤回）→ 回查 ID
create or replace function public.sample_apps_stale(p_shop text, p_run text)
returns setof text language sql stable as $$
  select application_id from public.sample_applications
   where shop_id = p_shop and status = 'PENDING' and last_run is distinct from p_run
   order by last_seen_at limit 500;
$$;

-- 回查结果写回：p_items = [{"id":"…","status":"REJECT_CANCELLED","t":1797000000}]（t = 接口 update_time；查不到的 status=NOT_FOUND）
-- 网页没审过的：已批类状态记 APPROVED、REJECT_CANCELLED 记 REJECTED，来源「TikTok后台」，时间取 update_time
create or replace function public.sample_apps_set_status(p_shop text, p_items jsonb)
returns int language plpgsql as $$
declare n int;
begin
  with x as (
    select id, status, coalesce(to_timestamp(t), now()) as at,
           case when status = 'REJECT_CANCELLED' then 'REJECTED'
                when status in ('AWAITING_SHIPMENT', 'APPROVED', 'SHIPPED', 'CONTENT_PENDING', 'COMPLETED', 'UNFULFILL_CANCELLED',
                                'UNFULFILLABLE_CANCELLED', 'SELLER_NOT_SHIP_CANCELLED', 'OPS_COMPLETED', 'OPS_FAILED') then 'APPROVED' end as res
      from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) j(id text, status text, t bigint)
     where coalesce(id, '') <> '' and coalesce(status, '') <> ''
  )
  update public.sample_applications a set status = x.status, status_time = x.at,
    review_result = coalesce(a.review_result, x.res),
    reviewed_at = case when a.review_result is null and x.res is not null then x.at else a.reviewed_at end,
    review_via = case when a.review_result is null and x.res is not null then 'TikTok后台' else a.review_via end
    from x
   where a.application_id = x.id and a.shop_id = p_shop;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.sample_cache_append(text, text, boolean, jsonb, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.sample_cache_fail(text, text) from public, anon, authenticated;
revoke execute on function public.sample_apps_stale(text, text) from public, anon, authenticated;
revoke execute on function public.sample_apps_set_status(text, jsonb) from public, anon, authenticated;
grant execute on function public.sample_cache_append(text, text, boolean, jsonb, jsonb, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.sample_cache_fail(text, text) to service_role;
grant execute on function public.sample_apps_stale(text, text) to service_role;
grant execute on function public.sample_apps_set_status(text, jsonb) to service_role;

select count(*) as sample_applications_rows from public.sample_applications;
-- 回退：页面在表缺失时照旧现读；drop table public.sample_applications 不影响 TikTok 端已批的单
