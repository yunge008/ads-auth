-- 寄样跟踪改用样品订单的真实寄出 / 签收时间（负责人 2026-12-22：「都改成准确的数据显示」）
-- 必须在 20261218140000_sample_tracking.sql 之后跑。
--
-- 原来天数、灰字时间用申样单 update_time（任何字段变都会刷新），例：
--   @adrianvincee 订单 587634082959099106：揽收 12-09 23:52、签收 12-15 11:10，申样单 update_time 12-22 06:01 → 页面原显示 12-22。
-- 样品订单在订单接口里有 collection_time（快递揽收 = 寄出）、delivery_time（签收），申样单接口没有。
-- 来源顺序：①库里 tts_orders（订单每日入库已同步的店，免调接口）②其余调 Get Order Detail（每次 ≤50 单），每天预拉窗口里跑。
-- 列：shipped_at 寄出、delivered_at 签收、order_checked_at 最后一次查订单接口的时间。

alter table public.sample_applications
  add column if not exists shipped_at timestamptz,
  add column if not exists delivered_at timestamptz,
  add column if not exists order_checked_at timestamptz;
-- 每店当天订单时间是否补完（预拉窗口里补完才不再排队）
alter table public.sample_review_cache add column if not exists order_at timestamptz;

-- ① 先用 tts_orders 补；返回还要查接口的订单号（已寄出后的状态、还没签收时间；已签收以外的状态 12 小时内查过的不再查）
create or replace function public.sample_order_fill(p_shop text, p_limit int default 1000)
returns setof text language plpgsql as $$
begin
  update public.sample_applications a
     set shipped_at = coalesce(to_timestamp(nullif(o.raw->>'collection_time', '')::bigint), a.shipped_at),
         delivered_at = coalesce(to_timestamp(nullif(o.raw->>'delivery_time', '')::bigint), a.delivered_at)
    from public.tts_orders o
   where a.shop_id = p_shop and o.shop_id = p_shop and o.order_id = a.order_id
     and a.order_id is not null and a.delivered_at is null
     and (o.raw ? 'collection_time' or o.raw ? 'delivery_time');
  return query
    select distinct a.order_id from public.sample_applications a
     where a.shop_id = p_shop and a.order_id is not null and a.delivered_at is null
       and a.status in ('SHIPPED', 'CONTENT_PENDING', 'COMPLETED', 'OPS_COMPLETED', 'UNFULFILL_CANCELLED', 'OPS_FAILED')
       and (a.order_checked_at is null
            or (a.status in ('SHIPPED', 'CONTENT_PENDING') and a.order_checked_at < now() - interval '12 hours'))
     limit greatest(1, least(coalesce(p_limit, 1000), 5000));
end $$;

-- ② 写接口结果：p_items = [{"o":订单号,"s":collection_time,"d":delivery_time}]（秒）；查过没返回的单也传 {"o":…}，只记 order_checked_at
create or replace function public.sample_order_set(p_shop text, p_items jsonb)
returns int language plpgsql as $$
declare n int;
begin
  update public.sample_applications a
     set shipped_at = coalesce(case when x.s > 0 then to_timestamp(x.s) end, a.shipped_at),
         delivered_at = coalesce(case when x.d > 0 then to_timestamp(x.d) end, a.delivered_at),
         order_checked_at = now()
    from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) x(o text, s bigint, d bigint)
   where a.shop_id = p_shop and a.order_id = x.o;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.sample_order_fill(text, int) from public, anon, authenticated;
revoke execute on function public.sample_order_set(text, jsonb) from public, anon, authenticated;
grant execute on function public.sample_order_fill(text, int) to service_role;
grant execute on function public.sample_order_set(text, jsonb) to service_role;

select count(*) filter (where order_id is not null) as with_order, count(*) as total from public.sample_applications;
-- 回退：页面读不到新列时退回「更新」时间显示；列和函数可留着
