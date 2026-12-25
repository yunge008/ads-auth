-- 评论查看 · 链接表展开的 SKU 行带上 seller SKU，搜 SKU 时只留搜到的（负责人 2026-12-25）
--   例：搜 3125-17 → 展开只有 AR3125-17 / AR3125-17-K，不再列 19、21；搜 3125-1 → 17、19 都在。
-- 不跑也不影响页面：SKU 行照旧全部显示。回退：重新执行 20261202130000 的 review_sku_table 段。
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
      'sku', coalesce((select c.seller_sku from sku_catalog c where c.country = p_shop and c.sku_id = g.sku_id and c.seller_sku <> ''),
                      (select min(m.merchant_sku) from sku_product_map m where m.country = p_shop and m.product_id = p_pid and m.sku_id = g.sku_id)),
      'base', jsonb_build_array(b1, b2, b3, b4, b5), 'range', jsonb_build_array(r1, r2, r3, r4, r5))
      order by (b1 + b2 + b3 + b4 + b5 + r1 + r2 + r3 + r4 + r5) desc), '[]'::jsonb))
  from g left join review_skus k on k.shop_key = p_shop and k.product_id = p_pid and k.sku_id = g.sku_id;
$$;
revoke all on function public.review_sku_table(text, text, date, date) from public, anon, authenticated;
grant execute on function public.review_sku_table(text, text, date, date) to service_role;
