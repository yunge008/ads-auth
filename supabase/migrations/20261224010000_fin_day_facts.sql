-- 财务订单面板：主汇总按日展开 + 结算率。
-- 新表 fin_day_facts（站点 × 下单日，结构同 fin_month_facts.doc，留 130 天）；fin_refresh_month 算月值时顺带写，不多扫一遍订单 / 结算。
-- 月值口径不变，doc.orders 只多一个 settle_base。每天 07:30 的 fin-panel-refresh 会一起更新近 3 个月。
-- 依赖 20261223150000（已执行）。

create table if not exists public.fin_day_facts (
  site text not null,
  d date not null,
  doc jsonb not null,
  refreshed_at timestamptz not null default now(),
  primary key (site, d)
);
alter table public.fin_day_facts enable row level security;
revoke all on public.fin_day_facts from anon, authenticated;
grant all on public.fin_day_facts to service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'ai_reader') then grant select on public.fin_day_facts to ai_reader; end if;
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
    select t.order_id, (t.create_time at time zone s.tz)::date as d, t.status is not distinct from 'CANCELLED' as canc,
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
    select o.order_id, o.d, o.canc, o.shipped, o.ret, o.wh, coalesce(li->>'sku_id','') as sku_id,
      coalesce(min(li->>'seller_sku'),'') as seller_sku, coalesce(min(li->>'sku_name'),'') as sku_name,
      count(*)::int as qty,
      round(sum(coalesce((li->>'original_price')::numeric, 0)), 2) as orig,
      round(sum(coalesce((li->>'original_price')::numeric, 0) - coalesce((li->>'seller_discount')::numeric, 0)), 2) as gmv
    from o cross join lateral jsonb_array_elements(case when jsonb_typeof(o.items) = 'array' then o.items else '[]'::jsonb end) li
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
    select p_site, d, doc, now() from day_doc where d >= current_date - 130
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
  delete from public.fin_day_facts where site = p_site and d < current_date - 130;
end $$;

revoke all on function public.fin_refresh_month(text, text) from public, anon, authenticated;
grant execute on function public.fin_refresh_month(text, text) to service_role;

-- 首次补近 3 个月的按日数据：每分钟一轮、每轮约 20 秒，约 6 分钟补完后自动删除（最多 1 小时）
create or replace function public.fin_day_init()
returns int language plpgsql security definer set search_path = '' as $$
declare t0 timestamptz := clock_timestamp(); r record; n int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return -1; end if;
  for r in
    select m.site, m.ym from public.fin_month_facts m join public.fin_shops s on s.site = m.site and s.enabled
    where m.ym <> 'pending' and m.ym >= to_char((now() at time zone 'Asia/Singapore') - interval '2 months', 'YYYY-MM')
      and (m.doc->'orders'->>'orders')::int > 0
      and not exists (select 1 from public.fin_day_facts x where x.site = m.site and to_char(x.d, 'YYYY-MM') = m.ym)
    order by m.ym desc, m.site
  loop
    perform public.fin_refresh_month(r.site, r.ym);
    n := n + 1;
    exit when clock_timestamp() - t0 > interval '20 seconds';
  end loop;
  return n;
end $$;
revoke all on function public.fin_day_init() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'fin-day-init') then perform cron.unschedule('fin-day-init'); end if;
  perform cron.schedule('fin-day-init', '* * * * *', format(
    $j$set statement_timeout = '8min'; select case when now() > %L::timestamptz then cron.unschedule('fin-day-init') when public.fin_day_init() = 0 then cron.unschedule('fin-day-init') end$j$,
    now() + interval '1 hour'));
end $$;

select jobname, schedule, active from cron.job where jobname like 'fin-%';
-- 回退：重跑 20261223150000 里的 fin_refresh_month 定义；drop table public.fin_day_facts;
