-- 评论查看：把 12-04 起误写在「PH」下的 PH2 店接口数据移回 PH2，并让 PH / PH2 从 11-27 起重拉出单（1223.743）。
-- 原因：PH2 店（应用 ph2，12-01 授权）与 PH 同为 region=PH，评价同步把两店都记成 PH，每晚只用 PH2 的令牌取数。
-- ⚠️ 必须在 Lovable 部署 reviews（1223.743）之后再跑；先跑的话当晚又会写错。避开新加坡 00:35–03:00。可重复执行（第二次不做任何事）。
do $$
begin
  create temp table ph2_pid on commit drop as
    select distinct product_id::text product_id from public.sku_catalog where country = 'PH2'
    except select product_id::text from public.sku_catalog where country = 'PH';

  if not exists (select 1 from public.review_daily r join ph2_pid using (product_id) where r.shop_key = 'PH' and r.source in ('api', 'api_init')) then
    raise notice '没有需要移动的行';
    return;
  end if;

  -- 部署后若已跑过一晚，PH2 自己的接口行先清掉（下一晚按快照差额与重拉补回），避免与移过来的重复
  delete from public.review_daily where shop_key = 'PH2' and source in ('api', 'api_init');
  delete from public.review_snapshot where shop_key = 'PH2';

  insert into public.review_products (shop_key, product_id, seller_sku, title)
    select 'PH2', p.product_id, p.seller_sku, p.title from public.review_products p join ph2_pid using (product_id) where p.shop_key = 'PH'
    on conflict (shop_key, product_id) do nothing;
  update public.review_daily r set shop_key = 'PH2' from ph2_pid x
    where r.product_id = x.product_id and r.shop_key = 'PH' and r.source in ('api', 'api_init');
  update public.review_snapshot r set shop_key = 'PH2' from ph2_pid x where r.product_id = x.product_id and r.shop_key = 'PH';
  delete from public.review_products p using ph2_pid x where p.product_id = x.product_id and p.shop_key = 'PH'
    and not exists (select 1 from public.review_daily d where d.shop_key = 'PH' and d.product_id = p.product_id);

  -- 出单从 11-27 起重拉（11-26 及以前没有被覆盖过）；PH2 更早的 180 天由同步自动回补
  update public.review_shops set api_until = '2026-11-26', state = '{}'::jsonb where shop_key = 'PH';
  update public.review_shops set api_until = '2026-11-26', orders_from = '2026-11-27', state = '{}'::jsonb where shop_key = 'PH2';
end $$;
