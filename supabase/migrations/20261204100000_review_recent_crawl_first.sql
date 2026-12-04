-- 评论查看：昨天、今天也以抓取为准，只有抓取为 0 时才用接口（负责人 2026-12-04，1204 变更）
-- 原因：接口批量放出评价，新加坡 12-03 当天接口新增 PH 208 / TH 86（抓取 90 / 45），原「取较大值」使趋势当天翻倍。
-- 其余不变：前天、大前天 抓取 ≥ 接口 × 90% 用抓取否则接口；4 天前及更早、无接口站点用抓取；api_init 不计入。

create or replace function public.review_effective(p_shops text[], p_q text, p_to date)
returns table (shop_key text, product_id text, d date, s1 int, s2 int, s3 int, s4 int, s5 int, orders int, rated boolean, init boolean)
language sql stable set search_path = public as $$
  with dd as (
    select r.shop_key, r.d,
           coalesce(sum(r.s1 + r.s2 + r.s3 + r.s4 + r.s5) filter (where r.source = 'crawl'), 0) c,
           coalesce(sum(r.s1 + r.s2 + r.s3 + r.s4 + r.s5) filter (where r.source = 'api'), 0) a,
           bool_or(r.source = 'api') has_api
    from review_daily r
    where r.d <= p_to and (p_shops is null or cardinality(p_shops) = 0 or r.shop_key = any (p_shops))
    group by r.shop_key, r.d
  ), pick as (
    select shop_key, d,
           has_api and case
             when d >= (now() at time zone 'Asia/Shanghai')::date - 1 then c = 0 and a > 0
             when d >= (now() at time zone 'Asia/Shanghai')::date - 3 then c < 0.9 * a
             else false end use_api
    from dd
  )
  select r.shop_key, r.product_id, r.d, r.s1, r.s2, r.s3, r.s4, r.s5,
         case when r.source = 'api' then r.orders end,
         case r.source when 'crawl' then not coalesce(k.use_api, false) when 'api' then coalesce(k.use_api, false) else false end,
         r.source = 'api_init'
  from review_daily r
  join review_products p on p.shop_key = r.shop_key and p.product_id = r.product_id
  left join pick k on k.shop_key = r.shop_key and k.d = r.d
  where r.d <= p_to
    and (p_shops is null or cardinality(p_shops) = 0 or r.shop_key = any (p_shops))
    and (coalesce(p_q, '') = '' or p.product_id ilike '%' || p_q || '%' or coalesce(p.seller_sku, '') ilike '%' || p_q || '%' or coalesce(p.title, '') ilike '%' || p_q || '%');
$$;

select public.ai_reader_refresh_grants();
