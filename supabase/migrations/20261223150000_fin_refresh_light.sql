-- 1223.746 修财务面板首次计算在线上卡住。
-- 现象：每分钟一轮，前 3 个小店算完，到 PH 当月单次超过 2 分钟（数据库单条语句上限）被取消，同一轮算好的一起回滚，下一轮从头再来。
-- 改法：①先停掉反复重试的任务 ②计算只带要用的字段，不把订单 / 结算原文写进临时文件 ③结算表补两个索引，不再整店扫描
--       ④每轮约 20 秒就提交，算好一个留一个 ⑤首次补算最多跑 3 小时，算完或到点自动删除
-- 依赖 20261223040000（已执行）。口径、结果不变（只是金额合计为 0 的字段不再列出）。

do $$ begin
  if exists (select 1 from cron.job where jobname = 'fin-panel-init') then perform cron.unschedule('fin-panel-init'); end if;
end $$;

create or replace function public.fin_refresh_month(p_site text, p_ym text)
returns void language plpgsql security definer set search_path = '' as $$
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
    select t.order_id, t.status is not distinct from 'CANCELLED' as canc,
      coalesce(nullif(t.raw->>'collection_time','0'),'') <> '' as shipped,
      t.status is distinct from 'CANCELLED' and jsonb_array_length(case when jsonb_typeof(t.returns) = 'array' then t.returns else '[]'::jsonb end) > 0 as ret,
      coalesce(wh.name, '') as wh,
      -- 只留要用的 5 个字段，不把整段商品原文写进临时文件
      (select jsonb_agg(jsonb_build_object('sku_id', li->'sku_id', 'seller_sku', li->'seller_sku', 'sku_name', li->'sku_name',
          'original_price', li->'original_price', 'seller_discount', li->'seller_discount'))
        from jsonb_array_elements(case when jsonb_typeof(t.raw->'line_items') = 'array' then t.raw->'line_items' else '[]'::jsonb end) li) as items
    from public.tts_orders t
    left join wh on wh.id = t.raw->>'warehouse_id'
    where t.shop_id = s.shop_id and t.create_time >= t0 and t.create_time < t1
  ), l as materialized (
    -- 一个 line_item = 一件；同单同 SKU 合并成一行（与后台订单导出一致）
    select o.order_id, o.canc, o.shipped, o.ret, o.wh, coalesce(li->>'sku_id','') as sku_id,
      coalesce(min(li->>'seller_sku'),'') as seller_sku, coalesce(min(li->>'sku_name'),'') as sku_name,
      count(*)::int as qty,
      round(sum(coalesce((li->>'original_price')::numeric, 0)), 2) as orig,
      round(sum(coalesce((li->>'original_price')::numeric, 0) - coalesce((li->>'seller_discount')::numeric, 0)), 2) as gmv
    from o cross join lateral jsonb_array_elements(case when jsonb_typeof(o.items) = 'array' then o.items else '[]'::jsonb end) li
    group by 1,2,3,4,5,6
  ), smp as materialized (
    select order_id, bool_and(orig = 0) as sample from l group by 1
  ), tx as materialized (
    select r.typ, r.ref, r.linked,
      coalesce((r.raw#>>'{revenue_breakdown,subtotal_before_discount_amount}')::numeric, 0)
        + coalesce((r.raw#>>'{revenue_breakdown,seller_discount_amount}')::numeric, 0) <> 0 as sale_row,
      -- 金额为 0 的字段不留（一笔交易约 80 个字段，多数为 0）
      (select jsonb_object_agg(a.path, a.amount) from public.fin_tx_amounts(r.raw) a where a.amount <> 0) as amts
    from (
    -- 归到本月的结算交易：①引用的订单在本店且创建于本月 ②订单行（或无引用的行）库里没有订单，用交易自带的订单创建时间
    select f.raw, coalesce(f.raw->>'type','ORDER') as typ, f.ref, true as linked
    from o cross join lateral (
      select x.raw, public.fin_tx_ref(x.raw) as ref from public.tts_finance_tx x
      where x.shop_id = s.shop_id and x.order_id = o.order_id
      offset 0  -- 固定按订单逐个查索引；整店哈希连接会把全部结算原文写进临时文件
    ) f where f.ref = o.order_id
    union all
    select f.raw, coalesce(f.raw->>'type','ORDER'), public.fin_tx_ref(f.raw), false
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
        'settled_orders', count(distinct order_id) filter (where settled)) from f),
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
end $$;

create or replace function public.fin_refresh_next(p_budget_s int default 20)
returns int language plpgsql security definer set search_path = '' as $$
declare
  t_start timestamptz := clock_timestamp();
  -- 今天新加坡 07:00（当天入库 06:40 / 06:52 已跑完）；7 点前算昨天的
  v_since timestamptz := (date_trunc('day', (now() at time zone 'Asia/Singapore') - interval '7 hours') + interval '7 hours') at time zone 'Asia/Singapore';
  v_this date := date_trunc('month', now() at time zone 'Asia/Singapore')::date;
  r record; n int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return -1; end if;
  for r in
    select s.site, m.ym from public.fin_shops s
    cross join (
      select to_char(d, 'YYYY-MM') as ym, d >= v_this - interval '2 months' as recent, d::date as d
      from generate_series(date '2026-08-01', v_this, interval '1 month') d
      union all select 'pending', true, null
    ) m
    left join public.fin_month_facts f on f.site = s.site and f.ym = m.ym
    where s.enabled
      and (select count(*) from public.tts_sync_state st where st.shop_id = s.shop_id and st.kind in ('orders','finance') and st.watermark is not null) = 2
      and (f.site is null or f.refreshed_at < case when m.recent then v_since else now() - interval '7 days' end)
    order by f.refreshed_at nulls first, m.d desc nulls last, s.site
  loop
    if r.ym = 'pending' then perform public.fin_refresh_pending(r.site);
    else perform public.fin_refresh_month(r.site, r.ym); end if;
    n := n + 1;
    exit when clock_timestamp() - t_start > make_interval(secs => p_budget_s);
  end loop;
  return n;
end $$;

revoke all on function public.fin_refresh_month(text, text), public.fin_refresh_next(int) from public, anon, authenticated;
grant execute on function public.fin_refresh_month(text, text), public.fin_refresh_next(int) to service_role;

-- 首次补算：前两轮各建一个索引（整表读一遍，单独一轮），之后每轮算几个「店铺 × 月份」
create or replace function public.fin_panel_init()
returns int language plpgsql security definer set search_path = '' as $$
begin
  if to_regclass('public.tts_fin_tx_create') is null then
    create index tts_fin_tx_create on public.tts_finance_tx (shop_id, order_create_time); return 1;
  end if;
  if to_regclass('public.tts_fin_tx_adjust') is null then
    create index tts_fin_tx_adjust on public.tts_finance_tx (shop_id) where tx_type is distinct from 'ORDER'; return 1;
  end if;
  return public.fin_refresh_next(20);
end $$;
revoke all on function public.fin_panel_init() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'fin-panel-refresh') then perform cron.unschedule('fin-panel-refresh'); end if;
  perform cron.schedule('fin-panel-refresh', '30-49 23 * * *', $j$set statement_timeout = '8min'; select public.fin_refresh_next()$j$);
  perform cron.schedule('fin-panel-init', '* * * * *', format(
    $j$set statement_timeout = '8min'; select case when now() > %L::timestamptz then cron.unschedule('fin-panel-init') when public.fin_panel_init() = 0 then cron.unschedule('fin-panel-init') end$j$,
    now() + interval '3 hours'));
end $$;

select jobname, schedule, active from cron.job where jobname like 'fin-panel%';
-- 回退：select cron.unschedule('fin-panel-init'); 再重跑 20261223040000 里的两个函数定义；索引可留
