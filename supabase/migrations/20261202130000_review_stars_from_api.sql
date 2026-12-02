-- 评论查看：星级条数认接口（负责人 2026-12-02，1202.453，这是变更不是延续）
-- 旧：crawl_until 随每次上传/自动采集推进，≤ crawl_until 的日子用抓取星级，之后用接口快照增量。
--     12-02 03:21 自动采集把 crawl_until 推到 12-01，但评价页当时还没有 12-01 的评价 → 12-01 被记成 0，接口的数被挡掉。
-- 新：有接口快照的站点，crawl_until 固定为「首个快照日 − 1」（2026-11-23），之后一律用接口；
--     首个快照日的 api_init = 该商品首个快照 − 抓取历史（≤ crawl_until）− 其间接口行，
--     使「抓取历史 + api_init + 接口增量」= 最新接口快照（2026-12-02 只读模拟：10 个站点逐商品增量相加 = 快照增长，不一致 0 个）。
--     抓取（自动采集/上传）只提供留言、订单号、图片、SKU，覆盖日记在新列 texts_until；抓取逐日星级保留，供每晚 3 天前核对。
-- 无接口的站点（PH2、PHL）不变：仍全用抓取，crawl_until 随上传推进。

alter table public.review_shops add column if not exists texts_until date; -- 留言覆盖至（自动采集/上传表）
update public.review_shops set texts_until = crawl_until where texts_until is null;

-- ① 有接口快照的站点：星级分界固定为首个快照日前一天
update public.review_shops s
set crawl_until = f.d0 - 1
from (select shop_key, min(d) d0 from public.review_snapshot group by shop_key) f
where f.shop_key = s.shop_key;

-- ② 重算 api_init（只动有快照的站点）
delete from public.review_daily d
using (select distinct shop_key from public.review_snapshot) k
where d.shop_key = k.shop_key and d.source = 'api_init';

insert into public.review_daily (shop_key, product_id, d, source, s1, s2, s3, s4, s5, orders, updated_at)
select f.shop_key, f.product_id, f.d0, 'api_init',
       f.s1 - coalesce(c.s1, 0) - coalesce(a.s1, 0), f.s2 - coalesce(c.s2, 0) - coalesce(a.s2, 0),
       f.s3 - coalesce(c.s3, 0) - coalesce(a.s3, 0), f.s4 - coalesce(c.s4, 0) - coalesce(a.s4, 0),
       f.s5 - coalesce(c.s5, 0) - coalesce(a.s5, 0), null, now()
from (select distinct on (shop_key, product_id) shop_key, product_id, d d0, s1, s2, s3, s4, s5
      from public.review_snapshot order by shop_key, product_id, d) f
join public.review_shops sh on sh.shop_key = f.shop_key
left join lateral (select sum(s1) s1, sum(s2) s2, sum(s3) s3, sum(s4) s4, sum(s5) s5 from public.review_daily x
                   where x.shop_key = f.shop_key and x.product_id = f.product_id and x.source = 'crawl' and x.d <= sh.crawl_until) c on true
left join lateral (select sum(s1) s1, sum(s2) s2, sum(s3) s3, sum(s4) s4, sum(s5) s5 from public.review_daily x
                   where x.shop_key = f.shop_key and x.product_id = f.product_id and x.source = 'api' and x.d > sh.crawl_until and x.d <= f.d0) a on true
where (f.s1 - coalesce(c.s1, 0) - coalesce(a.s1, 0), f.s2 - coalesce(c.s2, 0) - coalesce(a.s2, 0), f.s3 - coalesce(c.s3, 0) - coalesce(a.s3, 0),
       f.s4 - coalesce(c.s4, 0) - coalesce(a.s4, 0), f.s5 - coalesce(c.s5, 0) - coalesce(a.s5, 0)) <> (0, 0, 0, 0, 0);

-- ③ 评论内容列表：「待导入评论」占位只出现在留言还没覆盖到的日子（原按 crawl_until）
drop function if exists public.review_list(text[], date, date, int[], text, int, int, text, boolean, boolean);
create or replace function public.review_list(p_shops text[], p_from date, p_to date, p_stars int[], p_q text,
                                              p_limit int, p_offset int, p_sort text default 'ts', p_desc boolean default true,
                                              p_only boolean default false)
returns jsonb language sql stable set search_path = public as $$
  with t as (
    select 'text'::text kind, r.review_id, r.review_at ts, r.shop_key, r.product_id, coalesce(p.seller_sku, r.seller_sku) sku, r.seller_sku spec, p.title,
           r.star::int star, 1 cnt, false init, r.content, r.content_zh, r.reply, r.reply_zh, r.order_id, r.img_count::int img_count, r.imgs
    from review_texts r left join review_products p using (shop_key, product_id)
    where r.review_at >= p_from and r.review_at < p_to + 1
      and (not p_only or coalesce(r.content, '') <> '' or jsonb_array_length(coalesce(r.imgs, '[]'::jsonb)) > 0)
      and (p_shops is null or cardinality(p_shops) = 0 or r.shop_key = any (p_shops))
      and (p_stars is null or cardinality(p_stars) = 0 or r.star = any (p_stars))
      and (coalesce(p_q, '') = '' or r.product_id ilike '%' || p_q || '%' or coalesce(r.seller_sku, p.seller_sku, '') ilike '%' || p_q || '%'
           or coalesce(p.title, '') ilike '%' || p_q || '%')
  ),
  g as (
    select 'gap'::text kind, null::text review_id, (d.d + time '23:59:59') ts, d.shop_key, d.product_id, p.seller_sku sku, null::text spec, p.title,
           s.star, s.cnt, d.source = 'api_init' init, null::text content, null::text content_zh, null::text reply, null::text reply_zh,
           null::text order_id, 0 img_count, null::jsonb imgs
    from review_daily d
    join review_products p using (shop_key, product_id)
    left join review_shops sh using (shop_key)
    cross join lateral (values (1, d.s1), (2, d.s2), (3, d.s3), (4, d.s4), (5, d.s5)) as s(star, cnt)
    where not p_only and d.source in ('api', 'api_init') and d.d > coalesce(sh.texts_until, sh.crawl_until, date '1900-01-01')
      and d.d >= p_from and d.d <= p_to and s.cnt > 0
      and (p_shops is null or cardinality(p_shops) = 0 or d.shop_key = any (p_shops))
      and (p_stars is null or cardinality(p_stars) = 0 or s.star = any (p_stars))
      and (coalesce(p_q, '') = '' or d.product_id ilike '%' || p_q || '%' or coalesce(p.seller_sku, '') ilike '%' || p_q || '%'
           or coalesce(p.title, '') ilike '%' || p_q || '%')
  ),
  a as (select * from t union all select * from g)
  select jsonb_build_object(
    'total', (select count(*) from a),
    'rows', coalesce((select jsonb_agg(to_jsonb(x)) from (
      select * from a
      order by
        case when p_sort = 'sku' and not p_desc then sku end asc nulls last,
        case when p_sort = 'sku' and p_desc then sku end desc nulls last,
        case when p_sort = 'star' and not p_desc then star end asc,
        case when p_sort = 'star' and p_desc then star end desc,
        case when not p_desc and p_sort = 'ts' then ts end asc,
        ts desc
      limit p_limit offset p_offset) x), '[]'::jsonb));
$$;
revoke all on function public.review_list(text[], date, date, int[], text, int, int, text, boolean, boolean) from public, anon, authenticated;

-- ④ SKU 表：SKU 来自抓取，提示日期改为留言覆盖至
create or replace function public.review_sku_table(p_shop text, p_pid text, p_from date, p_to date)
returns jsonb language sql stable set search_path = public as $$
  with g as (
    select r.sku_id,
      coalesce(sum(s1) filter (where d < p_from), 0) b1, coalesce(sum(s2) filter (where d < p_from), 0) b2,
      coalesce(sum(s3) filter (where d < p_from), 0) b3, coalesce(sum(s4) filter (where d < p_from), 0) b4,
      coalesce(sum(s5) filter (where d < p_from), 0) b5,
      coalesce(sum(s1) filter (where d >= p_from), 0) r1, coalesce(sum(s2) filter (where d >= p_from), 0) r2,
      coalesce(sum(s3) filter (where d >= p_from), 0) r3, coalesce(sum(s4) filter (where d >= p_from), 0) r4,
      coalesce(sum(s5) filter (where d >= p_from), 0) r5
    from review_sku_daily r
    where r.shop_key = p_shop and r.product_id = p_pid and r.d <= p_to
    group by r.sku_id
  )
  select jsonb_build_object(
    'crawl_until', (select coalesce(texts_until, crawl_until) from review_shops where shop_key = p_shop),
    'rows', coalesce(jsonb_agg(jsonb_build_object(
      'sku_id', g.sku_id, 'spec', k.sku_spec,
      'base', jsonb_build_array(b1, b2, b3, b4, b5), 'range', jsonb_build_array(r1, r2, r3, r4, r5))
      order by (b1 + b2 + b3 + b4 + b5 + r1 + r2 + r3 + r4 + r5) desc), '[]'::jsonb))
  from g left join review_skus k on k.shop_key = p_shop and k.product_id = p_pid and k.sku_id = g.sku_id;
$$;
revoke all on function public.review_sku_table(text, text, date, date) from public, anon, authenticated;

select public.ai_reader_refresh_grants();

-- 核对（执行后可单独跑）：每个有接口的站点 系统累计 = 最新快照累计 + 无快照商品的抓取历史
-- select s.shop_key,
--   (select sum(s1+s2+s3+s4+s5) from review_daily d where d.shop_key = s.shop_key and ((d.source = 'crawl' and d.d <= s.crawl_until) or (d.source <> 'crawl' and d.d > s.crawl_until))) sys,
--   (select sum(s1+s2+s3+s4+s5) from (select distinct on (product_id) * from review_snapshot x where x.shop_key = s.shop_key order by product_id, d desc) y) snap
-- from review_shops s where s.shop_key in (select distinct shop_key from review_snapshot) order by 1;
