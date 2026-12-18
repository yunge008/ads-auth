-- 寄样跟踪（1218.687，负责人 2026-12-18 选：达人建联页新开「寄样跟踪」TAB）
-- 必须在 20261218130000_sample_applications.sql 之后跑。
--
-- 申样单 sample_applications 补寄样字段（接口 Search Sample Applications 原样返回，不另调物流接口）：
--   order_id 样品订单号 · tracking_number 运单号 · shipment_deadline 发货截止 · fulfillment_status 履约状态（PENDING/ONGOING/SUCCEED/FAILED/OVERDUE…）
--   created_at 申请时间 · 达人 / 商品名称（不在待审列表里出现过的单也能显示）
-- 状态刷新：每天预拉窗口（新加坡 07:10–07:58）读完待审后，按「最近更新时间」增量读全部状态（update_time_ge = 上次读到的时间 − 1 小时）；
--   首次回看 60 天。进度存 sample_review_cache.track_*。
-- 例：12-10 网页批 A1 → 12-12 TikTok 变 SHIPPED（带运单号）→ 12-13 07:10 增量读到 → 寄样跟踪显示「已寄出 · 运单号」；
--     12-15 变 CONTENT_PENDING → 显示「已收货 · 3 天」，超过 14 天没出素材标黄。
-- 体量：每张单约 300B（无显示行），60 天全部店铺估几千张 < 2MB。

alter table public.sample_applications
  add column if not exists order_id text,
  add column if not exists tracking_number text,
  add column if not exists shipment_deadline timestamptz,
  add column if not exists fulfillment_status text,
  add column if not exists created_at timestamptz,
  add column if not exists creator_open_id text,
  add column if not exists creator_nickname text,
  add column if not exists product_title text,
  add column if not exists sku_name text;
create index if not exists sample_applications_shop_created on public.sample_applications (shop_id, created_at);

alter table public.sample_review_cache
  add column if not exists track_since bigint,
  add column if not exists track_cursor jsonb,
  add column if not exists track_at timestamptz,
  add column if not exists track_error text;

-- 写一批增量结果。p_items 每项 = 接口原字段摘出来的：
-- {"id","status","t"(update_time),"ct"(create_time),"order_id","tracking_number","ship_dl","ful","oid","handle","nick","pid","title","sku_id","sku_name","appr_dl"}
-- 审核推断（网页没审过的单）：REJECT_CANCELLED → 已拒绝、时间 = update_time；已批类状态 → 已通过、来源 TikTok后台，
--   只有 AWAITING_SHIPMENT 才用 update_time 当审核时间（已寄出 / 已收货的 update_time 是后来的变化，不是审核时间 → 留空）
create or replace function public.sample_apps_track(p_shop text, p_items jsonb)
returns int language plpgsql as $$
declare n int;
begin
  with x as (
    select distinct on (id) id, status, case when t > 0 then to_timestamp(t) end as at, case when ct > 0 then to_timestamp(ct) end as cat,
           nullif(order_id, '') as order_id, nullif(tracking_number, '') as tracking_number,
           case when ship_dl > 0 then to_timestamp(ship_dl) end as ship_dl, nullif(ful, '') as ful,
           nullif(oid, '') as oid, lower(nullif(handle, '')) as handle, nullif(nick, '') as nick, nullif(pid, '') as pid,
           nullif(title, '') as title, nullif(sku_id, '') as sku_id, nullif(sku_name, '') as sku_name,
           case when appr_dl > 0 then to_timestamp(appr_dl) end as appr_dl,
           case when status = 'REJECT_CANCELLED' then 'REJECTED'
                when status in ('AWAITING_SHIPMENT', 'APPROVED', 'SHIPPED', 'CONTENT_PENDING', 'COMPLETED', 'UNFULFILL_CANCELLED',
                                'UNFULFILLABLE_CANCELLED', 'SELLER_NOT_SHIP_CANCELLED', 'OPS_COMPLETED', 'OPS_FAILED') then 'APPROVED' end as res
      from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) j(id text, status text, t bigint, ct bigint, order_id text, tracking_number text,
           ship_dl bigint, ful text, oid text, handle text, nick text, pid text, title text, sku_id text, sku_name text, appr_dl bigint)
     where coalesce(id, '') <> '' and coalesce(status, '') <> ''
     order by id, t desc nulls last
  )
  insert into public.sample_applications as a (application_id, shop_id, status, status_time, approve_deadline, creator_handle, product_id, sku_id,
         order_id, tracking_number, shipment_deadline, fulfillment_status, created_at, creator_open_id, creator_nickname, product_title, sku_name,
         review_result, reviewed_at, review_via, last_seen_at)
  select id, p_shop, status, at, appr_dl, handle, pid, sku_id, order_id, tracking_number, ship_dl, ful, cat, oid, nick, title, sku_name,
         res, case when res = 'REJECTED' or status = 'AWAITING_SHIPMENT' then at end, case when res is not null then 'TikTok后台' end, now()
    from x
  on conflict (application_id) do update set
    -- 网页刚批过（30 分钟内）而接口还没更新：保留已批状态
    status = case when a.review_result is not null and a.reviewed_at > now() - interval '30 minutes' and excluded.status = 'PENDING' then a.status else excluded.status end,
    status_time = case when a.review_result is not null and a.reviewed_at > now() - interval '30 minutes' and excluded.status = 'PENDING' then a.status_time
                       when a.status is distinct from excluded.status then coalesce(excluded.status_time, now()) else coalesce(a.status_time, excluded.status_time) end,
    approve_deadline = coalesce(excluded.approve_deadline, a.approve_deadline),
    creator_handle = coalesce(excluded.creator_handle, a.creator_handle),
    product_id = coalesce(excluded.product_id, a.product_id), sku_id = coalesce(excluded.sku_id, a.sku_id),
    order_id = coalesce(excluded.order_id, a.order_id), tracking_number = coalesce(excluded.tracking_number, a.tracking_number),
    shipment_deadline = coalesce(excluded.shipment_deadline, a.shipment_deadline), fulfillment_status = coalesce(excluded.fulfillment_status, a.fulfillment_status),
    created_at = coalesce(excluded.created_at, a.created_at), creator_open_id = coalesce(excluded.creator_open_id, a.creator_open_id),
    creator_nickname = coalesce(excluded.creator_nickname, a.creator_nickname), product_title = coalesce(excluded.product_title, a.product_title),
    sku_name = coalesce(excluded.sku_name, a.sku_name),
    review_result = coalesce(a.review_result, excluded.review_result),
    reviewed_at = case when a.review_result is null then excluded.reviewed_at else a.reviewed_at end,
    review_via = case when a.review_result is null then excluded.review_via else a.review_via end,
    last_seen_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.sample_apps_track(text, jsonb) from public, anon, authenticated;
grant execute on function public.sample_apps_track(text, jsonb) to service_role;

select count(*) filter (where order_id is not null) as with_order, count(*) as total from public.sample_applications;
-- 回退：页面「寄样跟踪」读不到新列时报错，不影响申样审核；新列与函数可留着
