-- 评论查看：星级来源按「站点 × 日期」选择（负责人 2026-12-03，1203.485，这是变更）
-- 旧：每个站点一个分界日 crawl_until，≤ 分界用抓取、之后用接口（api_init 在分界之后才计入）。
-- 新：对有接口数据的站点逐日判断（北京日期 T）：
--   · 昨天、今天（≥ T−1）→ 接口、抓取取条数多的那个（评价页最近一两天没出全；TH/VN/US/MX 接口晚一天出数，接口为 0 时用抓取）；
--   · 前天、大前天（T−3 ~ T−2）→ 该站点该日抓取条数 ≥ 接口 × 90% 用抓取，否则用接口（抓取还没补齐）；
--   · 4 天前及更早 → 抓取（已补齐；两路日期口径不同——接口按快照出现日、抓取按评价日——老日子逐日混用会重复/漏算）；
--   · 没有接口行的日子 / 没有接口的站点（PH2、PHL）→ 抓取。
--   · api_init（接口首个快照与抓取历史的差额）不再计入：历史以抓取为准。
-- 趋势 / 链接 / 差评提示都经 review_effective 取数，改这一处即可。
-- 另：review_settings.crawl_check_d 记录「抓取 vs 接口」核对已发过的日期，避免每晚 3 轮同步各发一次飞书。

alter table public.review_settings add column if not exists crawl_check_d date;

create or replace function public.review_effective(p_shops text[], p_q text, p_to date)
returns table (shop_key text, product_id text, d date, s1 int, s2 int, s3 int, s4 int, s5 int, orders int, rated boolean, init boolean)
language sql stable set search_path = public as $$
  with dd as (  -- 站点 × 日：抓取 / 接口条数（不受商品筛选影响）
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
             when d >= (now() at time zone 'Asia/Shanghai')::date - 1 then a > c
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
