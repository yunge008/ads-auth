-- TK 财务订单面板（fin-panel）：把 tts_orders / tts_finance_tx 原文按「店铺 × 订单创建月」压成一份 JSON，页面不再扫原文。
-- 口径同 finance-order 主汇总（按订单创建时间）；成本、汇率、仓库归类、广告费等飞书配置不在库里算，页面读飞书后再乘。
-- doc 结构（前端 src/lib/fin-panel/types.ts 同步）：
--   orders: {orders, units, sample, cancel, cancel_ship, refund, gmv, nonsample_units, settled_orders}
--   lines : [[sku_id, seller_sku, sku_name(仅 seller_sku 为空时), 仓库名, flags, 件数], ...]
--           flags: 1 样品单 2 行原价为 0 4 已取消 8 已发货 16 退货退款 32 财务销售行（成本件数口径）
--   fees  : {交易类型: {字段路径: 合计}}；字段路径 = 接口字段（rev./fee./tax./ship./shipsup./sup. 前缀表示所在层级）
-- 待核验（引用了订单但库里没有、或没有可用日期的调整行）存 ym='pending'，不计入任何月份。

create table if not exists public.fin_shops (
  shop_id text primary key,
  site text not null unique,
  tz text not null,
  enabled boolean not null default true
);
insert into public.fin_shops(shop_id, site, tz) values
  ('8646920450261288950','PH','Asia/Manila'),
  ('8646920450314045430','TH','Asia/Bangkok'),
  ('8646920450130020342','VN','Asia/Ho_Chi_Minh'),
  ('7494720669361540086','MY','Asia/Kuala_Lumpur'),
  ('8646920450052491254','SG','Asia/Singapore'),
  ('7496238521581733988','JP','Asia/Tokyo'),
  ('8647747183617214371','PH2','Asia/Manila'),
  ('7496202524765031009','MX-AR','America/Mexico_City'),
  ('7494206066492605792','MX-NE','America/Mexico_City'),
  ('7494137288213169746','MX-SJ','America/Mexico_City'),
  ('7496190506723674735','US','America/Los_Angeles')
on conflict (shop_id) do nothing;

create table if not exists public.fin_month_facts (
  site text not null,
  ym text not null,
  doc jsonb not null,
  refreshed_at timestamptz not null default now(),
  primary key (site, ym)
);
alter table public.fin_shops enable row level security;
alter table public.fin_month_facts enable row level security;
revoke all on public.fin_shops, public.fin_month_facts from anon, authenticated;
grant all on public.fin_shops, public.fin_month_facts to service_role;

-- 一笔结算交易的金额字段摊平：每个数字字段一行（编号、时间类字段不取）
create or replace function public.fin_tx_amounts(raw jsonb)
returns table (path text, amount numeric)
language sql immutable parallel safe set search_path = '' as $$
  select p.pre || e.key, (e.value #>> '{}')::numeric
  from (values
    ('', raw), ('rev.', raw->'revenue_breakdown'),
    ('fee.', raw#>'{fee_tax_breakdown,fee}'), ('tax.', raw#>'{fee_tax_breakdown,tax}'),
    ('ship.', raw->'shipping_cost_breakdown'), ('shipsup.', raw#>'{shipping_cost_breakdown,supplementary_component}'),
    ('sup.', raw->'supplementary_component')
  ) p(pre, obj)
  cross join lateral jsonb_each(case when jsonb_typeof(p.obj) = 'object' then p.obj else '{}'::jsonb end) e
  where jsonb_typeof(e.value) in ('number','string')
    and e.key !~ '(^|_)(id|time)$'
    and (e.value #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$'
$$;

-- 结算交易引用的订单号：订单行取 order_id，调整行取 adjustment_order_id；不是 8 位以上数字视为没有引用
create or replace function public.fin_tx_ref(raw jsonb)
returns text language sql immutable parallel safe set search_path = '' as $$
  select case when v ~ '^[0-9]{8,}$' then v end from (select
    case when coalesce(raw->>'type','ORDER') = 'ORDER' then raw->>'order_id'
         else coalesce(raw->>'adjustment_order_id', raw->>'associated_order_id', raw->>'order_id') end as v) x
$$;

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
      t.raw->'line_items' as items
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
    -- 归到本月的结算交易：①引用的订单在本店且创建于本月 ②订单行（或无引用的行）库里没有订单，用交易自带的订单创建时间
    select f.raw, coalesce(f.raw->>'type','ORDER') as typ, f.ref, true as linked
    from o cross join lateral (
      select x.raw, public.fin_tx_ref(x.raw) as ref from public.tts_finance_tx x
      where x.shop_id = s.shop_id and x.order_id = o.order_id
    ) f where f.ref = o.order_id
    union all
    select f.raw, coalesce(f.raw->>'type','ORDER'), public.fin_tx_ref(f.raw), false
    from public.tts_finance_tx f
    where f.shop_id = s.shop_id and f.order_create_time >= t0 and f.order_create_time < t1
      and (public.fin_tx_ref(f.raw) is null or coalesce(f.raw->>'type','ORDER') = 'ORDER')
      and not exists (select 1 from public.tts_orders t where t.shop_id = s.shop_id and t.order_id = public.fin_tx_ref(f.raw))
  ), sale as materialized (
    select ref as order_id,
      bool_or(coalesce((raw#>>'{revenue_breakdown,subtotal_before_discount_amount}')::numeric, 0)
            + coalesce((raw#>>'{revenue_breakdown,seller_discount_amount}')::numeric, 0) <> 0) as has_sale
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
        select typ, jsonb_object_agg(path, amount) || jsonb_build_object('n', max(n)) as sums from (
          select tx.typ, a.path, sum(a.amount) as amount, max(c.n) as n
          from tx cross join lateral public.fin_tx_amounts(tx.raw) a
          join (select typ, count(*) n from tx group by 1) c using (typ)
          group by 1,2) p group by 1) q), '{}'::jsonb)
  ) into v_doc;

  insert into public.fin_month_facts(site, ym, doc, refreshed_at) values (p_site, p_ym, v_doc, now())
  on conflict (site, ym) do update set doc = excluded.doc, refreshed_at = excluded.refreshed_at;
end $$;

-- 待核验调整行：引用的订单不在库里（多为 2026-08 之前的订单），或既没引用也没日期
create or replace function public.fin_refresh_pending(p_site text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.fin_shops; v_doc jsonb;
begin
  select * into strict s from public.fin_shops where site = p_site;
  select jsonb_build_object('rows', count(*),
      'pos', coalesce(sum(a) filter (where a > 0), 0), 'neg', coalesce(sum(a) filter (where a < 0), 0)) into v_doc
  from (
    select coalesce((f.raw->>'settlement_amount')::numeric, 0) as a
    from public.tts_finance_tx f
    where f.shop_id = s.shop_id and f.tx_type is distinct from 'ORDER'
      and (public.fin_tx_ref(f.raw) is not null or f.order_create_time is null)
      and not exists (select 1 from public.tts_orders t where t.shop_id = s.shop_id and t.order_id = public.fin_tx_ref(f.raw))
  ) x;
  insert into public.fin_month_facts(site, ym, doc, refreshed_at) values (p_site, 'pending', v_doc, now())
  on conflict (site, ym) do update set doc = excluded.doc, refreshed_at = excluded.refreshed_at;
end $$;

revoke all on function public.fin_refresh_month(text, text), public.fin_refresh_pending(text) from public, anon, authenticated;
grant execute on function public.fin_refresh_month(text, text), public.fin_refresh_pending(text) to service_role;
revoke all on function public.fin_tx_amounts(jsonb), public.fin_tx_ref(jsonb) from public, anon, authenticated;

-- 回写开关与目标表。默认关闭；summary_sheet / tk_sheet 是飞书文档里的 sheet 名（{yyyy} 换成年份）
create table if not exists public.fin_settings (
  id int primary key check (id = 1),
  writeback_enabled boolean not null default false,
  summary_sheet text not null default '汇总数据回写-日',
  tk_sheet text not null default '全站点汇总{yyyy}-日',
  last_writeback jsonb
);
insert into public.fin_settings(id) values (1) on conflict (id) do nothing;
alter table public.fin_settings enable row level security;
revoke all on public.fin_settings from anon, authenticated;
grant all on public.fin_settings to service_role;

-- 每次处理若干个「店铺 × 月份」，最多约 40 秒：
--   近 3 个月 + 待核验 → 每天重算一次；更早（到 2026-08，接口入库起点）→ 每 7 天重算一次
--   店铺的订单、财务还在回补（没有水位）→ 先不算，补完自动出现
create or replace function public.fin_refresh_next(p_budget_s int default 40)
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
    -- 刚入库一大批新店数据、统计信息还没更新时，查询计划会退化（MX-AR 单月 0.6 秒 → 超过 2 分钟），先更新三列统计（约 0.5 秒）
    if n = 0 then
      analyze public.tts_orders (shop_id, order_id, create_time);
      analyze public.tts_finance_tx (shop_id, order_id, order_create_time);
    end if;
    if r.ym = 'pending' then perform public.fin_refresh_pending(r.site);
    else perform public.fin_refresh_month(r.site, r.ym); end if;
    n := n + 1;
    exit when clock_timestamp() - t_start > make_interval(secs => p_budget_s);
  end loop;
  return n;
end $$;
revoke all on function public.fin_refresh_next(int) from public, anon, authenticated;
grant execute on function public.fin_refresh_next(int) to service_role;

-- MX-NE / MX-SJ 应用缺订单接口权限（105005），补授权并开入库后改 true
update public.fin_shops set enabled = false where site in ('MX-NE', 'MX-SJ');

-- 每天新加坡 07:30–07:49（UTC 23:30–23:49），落在 06:00–09:00 已唤醒窗口，避开 07:00 归因快照；算完后的几次空跑即返回
do $$ begin
  if exists (select 1 from cron.job where jobname = 'fin-panel-refresh') then perform cron.unschedule('fin-panel-refresh'); end if;
  perform cron.schedule('fin-panel-refresh', '30-49 23 * * *', 'select public.fin_refresh_next()');
  -- 首次建表后马上补齐：每分钟一轮，在回补的店由每天那轮补上
  if exists (select 1 from cron.job where jobname = 'fin-panel-init') then perform cron.unschedule('fin-panel-init'); end if;
  perform cron.schedule('fin-panel-init', '* * * * *',
    $j$select case when public.fin_refresh_next() = 0 then cron.unschedule('fin-panel-init') end$j$);
end $$;

select public.ai_reader_refresh_grants();
select jobname, schedule, active from cron.job where jobname like 'fin-panel%';
-- 回退：select cron.unschedule('fin-panel-refresh'); drop table public.fin_month_facts, public.fin_settings, public.fin_shops;
--       drop function public.fin_refresh_next(int), public.fin_refresh_month(text,text), public.fin_refresh_pending(text), public.fin_tx_amounts(jsonb), public.fin_tx_ref(jsonb);
