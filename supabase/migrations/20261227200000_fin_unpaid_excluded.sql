-- 1227.831 营收利润表不计没付款的订单（负责人 12-27：所有站都不计入任何地方；变更，2026-09 起，2026-08 及更早不变）
-- 没付款 = 已取消或待付款 + 非货到付款 + 没有付款时间。货到付款取消单本来就没有付款时间，照常计入。
-- 影响：订单量、件数、销售GMV、取消率、退货率、客单价、近 30 天。财务GMV、回款、成本、财务毛利不变（这类单没有结算、没发货）。
-- 例：MX-AR 2026-11 3,505 单里 686 单没付款 → 取消率 23.2% → 2.8%。
-- 与 20261224010000 的定义相比只多 unpaid 判断；work_mem 沿用 20261227110000。
create or replace function public.fin_refresh_month(p_site text, p_ym text)
returns void language plpgsql security definer set search_path = '' set work_mem = '32MB' as $$
declare
  s public.fin_shops;
  t0 timestamptz; t1 timestamptz;
  v_doc jsonb;
begin
  select * into strict s from public.fin_shops where site = p_site;
  t0 := (p_ym || '-01')::timestamp at time zone s.tz;
  t1 := ((p_ym || '-01')::date + interval '1 month')::timestamp at time zone s.tz;

  with wh as materialized (
    select e.key as id, e.value #>> '{}' as name
    from public.tts_sync_state st
    cross join lateral jsonb_each(case when jsonb_typeof(st.cursor) = 'object' then st.cursor else '{}'::jsonb end) e
    where st.shop_id = s.shop_id and st.kind = 'warehouses'
  ), o as materialized (
    select t.order_id, (t.create_time at time zone s.tz)::date as d, t.status is not distinct from 'CANCELLED' as canc,
      coalesce(nullif(t.raw->>'collection_time','0'),'') <> '' as shipped,
      t.status is distinct from 'CANCELLED' and jsonb_array_length(case when jsonb_typeof(t.returns) = 'array' then t.returns else '[]'::jsonb end) > 0 as ret,
      coalesce(wh.name, '') as wh,
      -- 没付款的单：非货到付款 + 没有付款时间，且已取消或待付款
      p_ym >= '2026-09' and t.status in ('CANCELLED', 'UNPAID') and coalesce(t.raw->>'is_cod', '') <> 'true'
        and coalesce(nullif(t.raw->>'paid_time', '0'), '') = '' as unpaid,
      -- 只留要用的 5 个字段，不把整段商品原文写进临时文件
      (select jsonb_agg(jsonb_build_object('sku_id', li->'sku_id', 'seller_sku', li->'seller_sku', 'sku_name', li->'sku_name',
          'original_price', li->'original_price', 'seller_discount', li->'seller_discount'))
        from jsonb_array_elements(case when jsonb_typeof(t.raw->'line_items') = 'array' then t.raw->'line_items' else '[]'::jsonb end) li) as items
    from public.tts_orders t
    left join wh on wh.id = t.raw->>'warehouse_id'
    where t.shop_id = s.shop_id and t.create_time >= t0 and t.create_time < t1
  ), l as materialized (
    -- 一个 line_item = 一件；同单同 SKU 合并成一行（与后台订单导出一致）
    select o.order_id, o.d, o.canc, o.shipped, o.ret, o.wh, coalesce(li->>'sku_id','') as sku_id,
      coalesce(min(li->>'seller_sku'),'') as seller_sku, coalesce(min(li->>'sku_name'),'') as sku_name,
      count(*)::int as qty,
      round(sum(coalesce((li->>'original_price')::numeric, 0)), 2) as orig,
      round(sum(coalesce((li->>'original_price')::numeric, 0) - coalesce((li->>'seller_discount')::numeric, 0)), 2) as gmv
    from o cross join lateral jsonb_array_elements(case when jsonb_typeof(o.items) = 'array' then o.items else '[]'::jsonb end) li
    where not o.unpaid
    group by 1,2,3,4,5,6,7
  ), smp as materialized (
    select order_id, bool_and(orig = 0) as sample from l group by 1
  ), tx as materialized (
    select r.d, r.typ, r.ref, r.linked,
      coalesce((r.raw#>>'{revenue_breakdown,subtotal_before_discount_amount}')::numeric, 0)
        + coalesce((r.raw#>>'{revenue_breakdown,seller_discount_amount}')::numeric, 0) <> 0 as sale_row,
      -- 金额为 0 的字段不留（一笔交易约 80 个字段，多数为 0）
      (select jsonb_object_agg(a.path, a.amount) from public.fin_tx_amounts(r.raw) a where a.amount <> 0) as amts
    from (
    -- 归到本月的结算交易：①引用的订单在本店且创建于本月 ②订单行（或无引用的行）库里没有订单，用交易自带的订单创建时间
    select o.d, f.raw, coalesce(f.raw->>'type','ORDER') as typ, f.ref, true as linked
    from o cross join lateral (
      select x.raw, public.fin_tx_ref(x.raw) as ref from public.tts_finance_tx x
      where x.shop_id = s.shop_id and x.order_id = o.order_id
      offset 0  -- 固定按订单逐个查索引；整店哈希连接会把全部结算原文写进临时文件
    ) f where f.ref = o.order_id
    union all
    select (f.order_create_time at time zone s.tz)::date, f.raw, coalesce(f.raw->>'type','ORDER'), public.fin_tx_ref(f.raw), false
    from public.tts_finance_tx f
    where f.shop_id = s.shop_id and f.order_create_time >= t0 and f.order_create_time < t1
      and (public.fin_tx_ref(f.raw) is null or coalesce(f.raw->>'type','ORDER') = 'ORDER')
      and not exists (select 1 from public.tts_orders t where t.shop_id = s.shop_id and t.order_id = public.fin_tx_ref(f.raw))
    ) r
  ), sale as materialized (
    select ref as order_id,
      bool_or(sale_row) as has_sale
    from tx where linked and typ = 'ORDER' group by 1
  ), f as materialized (
    select l.*, smp.sample,
      sale.order_id is not null and (not l.canc or l.shipped)
        and (smp.sample or (sale.has_sale and l.gmv <> 0)) as settled
    from l join smp using (order_id) left join sale using (order_id)
  ), day_doc as (
    -- 同一次扫描顺带按下单日各出一份，结构与月的 doc 相同
    select d.d, jsonb_build_object('orders', d.orders, 'lines', coalesce(ln.lines, '[]'::jsonb), 'fees', coalesce(fe.fees, '{}'::jsonb)) as doc
    from (select f.d, jsonb_build_object(
        'orders', count(distinct order_id), 'units', coalesce(sum(qty),0),
        'sample', count(distinct order_id) filter (where sample),
        'cancel', count(distinct order_id) filter (where canc and not sample),
        'cancel_ship', count(distinct order_id) filter (where canc and shipped and not sample),
        'refund', count(distinct order_id) filter (where ret and not sample),
        'gmv', coalesce(sum(gmv),0),
        'nonsample_units', coalesce(sum(qty) filter (where orig <> 0),0),
        'settled_orders', count(distinct order_id) filter (where settled),
        -- 会进结算的订单：只排除发货前取消
        'settle_base', count(distinct order_id) filter (where not canc or shipped)) as orders from f group by f.d) d
    left join (
      select g.d, jsonb_agg(jsonb_build_array(sku_id, seller_sku, sku_name, wh, flags, qty) order by sku_id, seller_sku, wh, flags) as lines from (
        select f.d, sku_id, seller_sku, case when seller_sku = '' then sku_name else '' end as sku_name, wh,
          sample::int + (orig = 0)::int*2 + canc::int*4 + shipped::int*8 + ret::int*16 + settled::int*32 as flags,
          sum(qty)::int as qty
        from f group by 1,2,3,4,5,6) g group by g.d) ln using (d)
    left join (
      select q.d, jsonb_object_agg(typ, sums) as fees from (
        select c.d, c.typ, coalesce(p.sums, '{}'::jsonb) || jsonb_build_object('n', c.n) as sums
        from (select d, typ, count(*) n from tx group by 1,2) c
        left join (select d, typ, jsonb_object_agg(path, amount) as sums from (
          select tx.d, tx.typ, a.key as path, sum(a.value::numeric) as amount
          from tx cross join lateral jsonb_each_text(tx.amts) a group by 1,2,3) g group by 1,2) p using (d, typ)) q group by q.d) fe using (d)
  ), day_put as (
    insert into public.fin_day_facts(site, d, doc, refreshed_at)
    select p_site, d, doc, now() from day_doc where d >= current_date - 35
    on conflict (site, d) do update set doc = excluded.doc, refreshed_at = excluded.refreshed_at
  )
  select jsonb_build_object(
    'orders', (select jsonb_build_object(
        'orders', count(distinct order_id), 'units', coalesce(sum(qty),0),
        'sample', count(distinct order_id) filter (where sample),
        'cancel', count(distinct order_id) filter (where canc and not sample),
        'cancel_ship', count(distinct order_id) filter (where canc and shipped and not sample),
        'refund', count(distinct order_id) filter (where ret and not sample),
        'gmv', coalesce(sum(gmv),0),
        'nonsample_units', coalesce(sum(qty) filter (where orig <> 0),0),
        'settled_orders', count(distinct order_id) filter (where settled),
        -- 会进结算的订单：只排除发货前取消
        'settle_base', count(distinct order_id) filter (where not canc or shipped)) from f),
    'lines', coalesce((select jsonb_agg(jsonb_build_array(sku_id, seller_sku, sku_name, wh, flags, qty) order by sku_id, seller_sku, wh, flags) from (
        select sku_id, seller_sku, case when seller_sku = '' then sku_name else '' end as sku_name, wh,
          sample::int + (orig = 0)::int*2 + canc::int*4 + shipped::int*8 + ret::int*16 + settled::int*32 as flags,
          sum(qty)::int as qty
        from f group by 1,2,3,4,5) g), '[]'::jsonb),
    'fees', coalesce((select jsonb_object_agg(typ, sums) from (
        select c.typ, coalesce(p.sums, '{}'::jsonb) || jsonb_build_object('n', c.n) as sums
        from (select typ, count(*) n from tx group by 1) c
        left join (select typ, jsonb_object_agg(path, amount) as sums from (
          select tx.typ, a.key as path, sum(a.value::numeric) as amount
          from tx cross join lateral jsonb_each_text(tx.amts) a group by 1,2) g group by 1) p using (typ)) q), '{}'::jsonb)
  ) into v_doc;

  insert into public.fin_month_facts(site, ym, doc, refreshed_at) values (p_site, p_ym, v_doc, now())
  on conflict (site, ym) do update set doc = excluded.doc, refreshed_at = excluded.refreshed_at;
  delete from public.fin_day_facts where site = p_site and d < current_date - 35;
end $$;

revoke all on function public.fin_refresh_month(text, text) from public, anon, authenticated;
grant execute on function public.fin_refresh_month(text, text) to service_role;

-- 重算 2026-09 起各月：每分钟一轮、每轮约 20 秒，算完自动删除（最多 1 小时）；没跑完的由次日 07:30 每日重算接上
create or replace function public.fin_unpaid_init()
returns int language plpgsql security definer set search_path = '' set work_mem = '32MB' as $$
declare t0 timestamptz := clock_timestamp(); r record; n int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return -1; end if;
  for r in
    select m.site, m.ym from public.fin_month_facts m join public.fin_shops s on s.site = m.site and s.enabled
    where m.ym >= '2026-09' and m.ym <> 'pending' and m.locked_at is null and m.refreshed_at = '2026-01-01+00'
    order by m.ym desc, m.site
  loop
    perform public.fin_refresh_month(r.site, r.ym);
    n := n + 1;
    exit when clock_timestamp() - t0 > interval '20 seconds';
  end loop;
  return n;
end $$;
revoke all on function public.fin_unpaid_init() from public, anon, authenticated;

update public.fin_month_facts set refreshed_at = '2026-01-01+00' where ym >= '2026-09' and ym <> 'pending' and locked_at is null;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'fin-unpaid-init') then perform cron.unschedule('fin-unpaid-init'); end if;
  perform cron.schedule('fin-unpaid-init', '* * * * *', format(
    $j$set statement_timeout = '8min'; select case when now() > %L::timestamptz then cron.unschedule('fin-unpaid-init') when public.fin_unpaid_init() = 0 then cron.unschedule('fin-unpaid-init') end$j$,
    now() + interval '1 hour'));
end $$;

-- 应返回 1 行：fin-unpaid-init，待重算约 44 个 站点×月份
select jobname, active, (select count(*) from public.fin_month_facts where refreshed_at = '2026-01-01+00') as todo from cron.job where jobname = 'fin-unpaid-init';
-- 回退：重跑 20261224010000 里的 fin_refresh_month 定义，再跑 20261227110000 的两条 alter，然后重跑本文件从 fin_unpaid_init 起的部分
