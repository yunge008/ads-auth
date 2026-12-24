-- 评论查看：筛选框支持 SKU ID、seller SKU（负责人 2026-12-24，1225.774）
-- 映射来源：sku_catalog（接口每晚）+ sku_product_map（飞书）；两边都没有的旧 SKU 用抓取表 review_skus。
-- 趋势 / 链接 / 低分链接：搜到 SKU → 显示它所在的链接；评论内容 / 修改记录：只留该 SKU 的行。
--   例：AR1124-B 的 SKU ID 1738511432173062134 → 链接 1738511138227259382；评论内容只出这个 SKU 的评价。
-- 变更：商品 ID / SKU ID 只在输入 ≥6 位纯数字时匹配（原来搜 333 会带出商品 ID 里碰巧含 333 的链接）。
-- 回退：重新执行 20261204100000（review_effective）、20261202130000 的 review_list 段、20261202160000 的 review_edit_list 段。

create or replace function public.review_match_skus(p_q text)
returns table (shop_key text, product_id text, sku_id text)
language sql stable set search_path = public as $$
  select c.country, c.product_id, c.sku_id from sku_catalog c
   where coalesce(p_q, '') <> '' and (c.seller_sku ilike '%' || p_q || '%' or (p_q ~ '^[0-9]{6,}$' and c.sku_id ilike '%' || p_q || '%'))
  union
  select s.country, s.product_id, s.sku_id from sku_product_map s
   where coalesce(p_q, '') <> '' and (s.merchant_sku ilike '%' || p_q || '%' or (p_q ~ '^[0-9]{6,}$' and s.sku_id ilike '%' || p_q || '%'))
  union
  select k.shop_key, k.product_id, k.sku_id from review_skus k
   where p_q ~ '^[0-9]{6,}$' and k.sku_id ilike '%' || p_q || '%';
$$;

create or replace function public.review_match_products(p_q text)
returns table (shop_key text, product_id text)
language sql stable set search_path = public as $$
  select p.shop_key, p.product_id from review_products p
   where coalesce(p_q, '') <> '' and ((p_q ~ '^[0-9]{6,}$' and p.product_id ilike '%' || p_q || '%')
     or p.seller_sku ilike '%' || p_q || '%' or p.title ilike '%' || p_q || '%')
  union
  select m.shop_key, m.product_id from review_match_skus(p_q) m;
$$;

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
    and (coalesce(p_q, '') = '' or (r.shop_key, r.product_id) in (select m.shop_key, m.product_id from review_match_products(p_q) m));
$$;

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
      and (coalesce(p_q, '') = '' or (p_q ~ '^[0-9]{6,}$' and r.product_id ilike '%' || p_q || '%')
           or (r.shop_key, r.sku_id) in (select m.shop_key, m.sku_id from review_match_skus(p_q) m)
           or coalesce(r.seller_sku, p.seller_sku, '') ilike '%' || p_q || '%' or coalesce(p.title, '') ilike '%' || p_q || '%')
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
      and (coalesce(p_q, '') = '' or (d.shop_key, d.product_id) in (select m.shop_key, m.product_id from review_match_products(p_q) m))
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

create or replace function public.review_edit_list(p_shops text[], p_from date, p_to date, p_q text, p_limit int, p_offset int)
returns jsonb language sql stable set search_path = public as $$
  with a as (
    select e.*, p.seller_sku sku, p.title
    from review_text_edits e left join review_products p on p.shop_key = e.shop_key and p.product_id = e.product_id
    where e.detected_at >= p_from and e.detected_at < p_to + 1
      and (p_shops is null or cardinality(p_shops) = 0 or e.shop_key = any (p_shops))
      and (coalesce(p_q, '') = '' or e.order_id ilike '%' || p_q || '%' or e.user_name ilike '%' || p_q || '%'
           or e.old_content ilike '%' || p_q || '%' or e.new_content ilike '%' || p_q || '%'
           or (p_q ~ '^[0-9]{6,}$' and e.product_id ilike '%' || p_q || '%')
           or (e.shop_key, e.sku_id) in (select m.shop_key, m.sku_id from review_match_skus(p_q) m)
           or (e.sku_id is null and coalesce(p.seller_sku, '') ilike '%' || p_q || '%'))
  )
  select jsonb_build_object(
    'total', (select count(*) from a),
    'rows', coalesce((select jsonb_agg(to_jsonb(x)) from (select * from a order by detected_at desc, id desc limit p_limit offset p_offset) x), '[]'::jsonb));
$$;

revoke all on function public.review_match_skus(text), public.review_match_products(text), public.review_effective(text[], text, date),
  public.review_list(text[], date, date, int[], text, int, int, text, boolean, boolean),
  public.review_edit_list(text[], date, date, text, int, int) from public, anon, authenticated;
grant execute on function public.review_match_skus(text), public.review_match_products(text), public.review_effective(text[], text, date),
  public.review_list(text[], date, date, int[], text, int, int, text, boolean, boolean),
  public.review_edit_list(text[], date, date, text, int, int) to service_role;

select public.ai_reader_refresh_grants();
