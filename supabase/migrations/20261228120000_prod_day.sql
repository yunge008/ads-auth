-- 商品表现（负责人 2026-12-28 批准）：站点 × 下单日 × listing × SKU 的每日结果，只存结果不存订单。口径见 docs/PRODUCT_REPORT.md。
-- fin_refresh_month 算营收利润表时顺带写（同一次扫描），不加定时任务；营收利润表各数字不变。
-- 与 20261227200000 的定义相比：多取 product_id、退款 SKU，多写 prod_day；unpaid 规则不变（营收利润表 2026-09 起）。
-- 可重复跑。首次补 2026-08 起的数据：每分钟一轮、每轮约 20 秒，算完自动删除。
create table if not exists public.prod_day (
  site text not null,
  d date not null,                 -- 下单日（站点当地）
  pid text not null default '',    -- listing；'' = 全站合计行
  sku_id text not null default '', -- '' = listing（或全站）合计行，订单已去重
  seller text not null default '', -- 商家 SKU
  name text not null default '',   -- 变体名，只在商家 SKU 为空时存
  n int not null default 0,        -- 订单量：不含样品、不含没付款
  b int not null default 0,        -- 发货前取消
  a int not null default 0,        -- 发货后取消
  r int not null default 0,        -- 有退货退款申请
  ns int not null default 0,       -- 已结算单
  sn int not null default 0,       -- 样品单（不含发货前取消）
  sns int not null default 0,      -- 样品已结算单
  g numeric not null default 0,    -- 销售 GMV（本币，下同）
  s numeric not null default 0,    -- 结算额
  fg numeric not null default 0,   -- 财务收入
  fr numeric not null default 0,   -- 财务退款（负数）
  ss numeric not null default 0,   -- 样品结算额
  ad numeric not null default 0,   -- 广告费 USD，只在 listing 合计行
  ux numeric not null default 0,   -- 对不到商品的结算额，只在全站合计行
  w jsonb,                         -- {仓库: [件（含取消）, 已结算件, 样品件, 样品已结算件]}，只在 SKU 行
  primary key (site, d, pid, sku_id)
);
alter table public.prod_day enable row level security;
revoke all on public.prod_day from anon, authenticated;
grant all on public.prod_day to service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'ai_reader') then grant select on public.prod_day to ai_reader; end if;
end $$;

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
      t.status in ('CANCELLED', 'UNPAID') and coalesce(t.raw->>'is_cod', '') <> 'true'
        and coalesce(nullif(t.raw->>'paid_time', '0'), '') = '' as unpaid,
      -- 申请退货退款的 SKU（商品表现用）
      (select array_agg(distinct x->>'sku_id') from jsonb_array_elements(case when jsonb_typeof(t.returns) = 'array' then t.returns else '[]'::jsonb end) x
        where coalesce(x->>'sku_id', '') <> '') as ret_skus,
      -- 只留要用的 6 个字段，不把整段商品原文写进临时文件
      (select jsonb_agg(jsonb_build_object('sku_id', li->'sku_id', 'seller_sku', li->'seller_sku', 'sku_name', li->'sku_name', 'product_id', li->'product_id',
          'original_price', li->'original_price', 'seller_discount', li->'seller_discount'))
        from jsonb_array_elements(case when jsonb_typeof(t.raw->'line_items') = 'array' then t.raw->'line_items' else '[]'::jsonb end) li) as items
    from public.tts_orders t
    left join wh on wh.id = t.raw->>'warehouse_id'
    where t.shop_id = s.shop_id and t.create_time >= t0 and t.create_time < t1
  ), la as materialized (
    -- 一个 line_item = 一件；同单同 SKU 合并成一行（与后台订单导出一致）
    select o.order_id, o.d, o.canc, o.shipped, o.ret, o.wh, coalesce(li->>'sku_id','') as sku_id, o.unpaid,
      coalesce(max(li->>'product_id'),'') as pid,
      coalesce(min(li->>'seller_sku'),'') as seller_sku, coalesce(min(li->>'sku_name'),'') as sku_name,
      count(*)::int as qty,
      round(sum(coalesce((li->>'original_price')::numeric, 0)), 2) as orig,
      round(sum(coalesce((li->>'original_price')::numeric, 0) - coalesce((li->>'seller_discount')::numeric, 0)), 2) as gmv
    from o cross join lateral jsonb_array_elements(case when jsonb_typeof(o.items) = 'array' then o.items else '[]'::jsonb end) li
    group by 1,2,3,4,5,6,7,8
  ), l as materialized (
    -- 没付款的单不计：营收利润表 2026-09 起（更早月份不变），商品表现全部月份
    select * from la where not (unpaid and p_ym >= '2026-09')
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
  ), osum as materialized (
    -- 商品表现：每单的结算额 / 收入 / 退款，按成交价分给单内各 SKU
    select ref as order_id, sum(coalesce((amts->>'settlement_amount')::numeric, 0)) as s,
      sum(coalesce((amts->>'rev.subtotal_before_discount_amount')::numeric, 0) + coalesce((amts->>'rev.seller_discount_amount')::numeric, 0)) as fg,
      sum(coalesce((amts->>'rev.refund_subtotal_before_discount_amount')::numeric, 0) + coalesce((amts->>'rev.seller_discount_refund_amount')::numeric, 0)) as fr
    from tx where linked group by 1
  ), pl as materialized (
    select f.*, f.ret and (o.ret_skus is null or f.sku_id = any(o.ret_skus)) as sret,
      osum.s * x.sh as s, osum.fg * x.sh as fg, osum.fr * x.sh as fr
    from (select f.*, sum(gmv) over w as og, count(*) over w as ok from f where not unpaid window w as (partition by order_id)) f
    join o using (order_id) left join osum using (order_id)
    cross join lateral (select case when f.og <> 0 then f.gmv / f.og else 1.0 / f.ok end as sh) x
  ), pw as (
    -- 件数按仓库分（头程、海外仓费只算海外仓发的）：{仓库: [件（含取消）, 已结算件, 样品件（不含发货前取消）, 样品已结算件]}
    select d, pid, sku_id, jsonb_object_agg(wh, jsonb_build_array(u, us, su, sus)) as w from (
      select d, pid, sku_id, wh, coalesce(sum(qty) filter (where not sample), 0) as u, coalesce(sum(qty) filter (where not sample and settled), 0) as us,
        coalesce(sum(qty) filter (where sample and (not canc or shipped)), 0) as su, coalesce(sum(qty) filter (where sample and settled), 0) as sus
      from pl group by 1,2,3,4) q group by 1,2,3
  ), pd as materialized (
    -- 一级一次去重：站点（pid = sku_id = ''）、listing（sku_id = ''）、SKU
    select d, coalesce(pid, '') as pid, coalesce(sku_id, '') as sku_id, grouping(pid) + grouping(sku_id) as lv,
      case when grouping(sku_id) = 0 then max(seller_sku) else '' end as seller,
      case when grouping(sku_id) = 0 and max(seller_sku) = '' then max(sku_name) else '' end as name,
      count(distinct order_id) filter (where not sample)::int as n,
      count(distinct order_id) filter (where not sample and canc and not shipped)::int as b,
      count(distinct order_id) filter (where not sample and canc and shipped)::int as a,
      (case when grouping(pid) = 1 then count(distinct order_id) filter (where not sample and ret) else count(distinct order_id) filter (where not sample and sret) end)::int as r,
      count(distinct order_id) filter (where not sample and settled)::int as ns,
      count(distinct order_id) filter (where sample and (not canc or shipped))::int as sn,
      count(distinct order_id) filter (where sample and settled)::int as sns,
      coalesce(sum(gmv) filter (where not sample), 0) as g,
      round(coalesce(sum(pl.s) filter (where not sample), 0), 2) as s, round(coalesce(sum(pl.fg) filter (where not sample), 0), 2) as fg,
      round(coalesce(sum(pl.fr) filter (where not sample), 0), 2) as fr, round(coalesce(sum(pl.s) filter (where sample), 0), 2) as ss
    from pl group by grouping sets ((d), (d, pid), (d, pid, sku_id))
  ), pad as (
    -- 广告费（USD）记在 listing 上；接口从 2026-09-02 起有
    select stat_date as d, spu::text as pid, round(sum(cost_c) / 100.0, 2) as ad from public.co_daily
    where country = p_site and stat_date >= (p_ym || '-01')::date and stat_date < (p_ym || '-01')::date + interval '1 month'
    group by 1, 2 having sum(cost_c) <> 0
  ), pun as (
    -- 库里没有对应订单的结算（对不到商品）：记在站点行 ux
    select d, round(sum(coalesce((amts->>'settlement_amount')::numeric, 0)), 2) as s from tx where not linked group by 1
  ), pr as materialized (
    select pd.d, pd.pid, pd.sku_id, pd.seller, pd.name, pd.n, pd.b, pd.a, pd.r, pd.ns, pd.sn, pd.sns, pd.g, pd.s, pd.fg, pd.fr, pd.ss,
      case when pd.lv = 1 then coalesce(pad.ad, 0) else 0 end as ad, case when pd.lv = 2 then coalesce(pun.s, 0) else 0 end as ux, pw.w
    from pd left join pad on pd.lv = 1 and pad.d = pd.d and pad.pid = pd.pid
    left join pun on pd.lv = 2 and pun.d = pd.d
    left join pw on pd.lv = 0 and pw.d = pd.d and pw.pid = pd.pid and pw.sku_id = pd.sku_id
    where pd.lv = 2 or pd.pid <> ''
    union all
    select pad.d, pad.pid, '', '', '', 0,0,0,0,0,0,0, 0,0,0,0,0, pad.ad, 0, null from pad
    where not exists (select 1 from pd where pd.lv = 1 and pd.d = pad.d and pd.pid = pad.pid)
    union all
    select pun.d, '', '', '', '', 0,0,0,0,0,0,0, 0,0,0,0,0, 0, pun.s, null from pun
    where not exists (select 1 from pd where pd.lv = 2 and pd.d = pun.d)
  ), prod_put as (
    insert into public.prod_day as t (site, d, pid, sku_id, seller, name, n, b, a, r, ns, sn, sns, g, s, fg, fr, ss, ad, ux, w)
    select p_site, pr.* from pr
    on conflict (site, d, pid, sku_id) do update set seller = excluded.seller, name = excluded.name, n = excluded.n, b = excluded.b, a = excluded.a, r = excluded.r,
      ns = excluded.ns, sn = excluded.sn, sns = excluded.sns, g = excluded.g, s = excluded.s, fg = excluded.fg, fr = excluded.fr, ss = excluded.ss, ad = excluded.ad, ux = excluded.ux, w = excluded.w
    where (t.seller, t.name, t.n, t.b, t.a, t.r, t.ns, t.sn, t.sns, t.g, t.s, t.fg, t.fr, t.ss, t.ad, t.ux, t.w)
      is distinct from (excluded.seller, excluded.name, excluded.n, excluded.b, excluded.a, excluded.r, excluded.ns, excluded.sn, excluded.sns, excluded.g, excluded.s, excluded.fg, excluded.fr, excluded.ss, excluded.ad, excluded.ux, excluded.w)
  ), prod_del as (
    delete from public.prod_day t where t.site = p_site and t.d >= (p_ym || '-01')::date and t.d < (p_ym || '-01')::date + interval '1 month'
      and not exists (select 1 from pr where pr.d = t.d and pr.pid = t.pid and pr.sku_id = t.sku_id)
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
  delete from public.prod_day where site = p_site and d < current_date - interval '24 months';
end $$;

revoke all on function public.fin_refresh_month(text, text) from public, anon, authenticated;
grant execute on function public.fin_refresh_month(text, text) to service_role;

-- 页面读数：一次返回一个站点一段日期（绕开接口 1000 行上限）。p_money = false 时不返回任何金额
create or replace function public.prod_day_read(p_site text, p_from date, p_to date, p_money boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  with t as materialized (
    select * from public.prod_day where site = p_site and d between p_from and p_to and (p_money or n > 0)
  ), k as materialized (
    -- 商品、仓库名各只传一次，行里放序号（一个站点两个月约 2 万行）
    select q.*, row_number() over (order by pid, sku_id, seller, name) - 1 as i from (select distinct pid, sku_id, seller, name from t) q
  ), h as materialized (
    select q.wh, row_number() over (order by wh) - 1 as i from (select distinct jsonb_object_keys(w) as wh from t where p_money and w is not null) q
  )
  select jsonb_build_object(
    'min', (select min(d) from public.prod_day where site = p_site),
    'max', (select max(d) from public.prod_day where site = p_site and pid = '' and n > 0),
    'at', (select max(refreshed_at) from public.fin_month_facts where site = p_site and ym <> 'pending'),
    'keys', coalesce((select jsonb_agg(jsonb_build_array(pid, sku_id, seller, name) order by i) from k), '[]'::jsonb),
    'whs', coalesce((select jsonb_agg(wh order by i) from h), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(case when p_money
        then jsonb_build_array(t.d - p_from, k.i, n, b, a, r, ns, sn, sns, trim_scale(g), trim_scale(s), trim_scale(fg), trim_scale(fr), trim_scale(ss), trim_scale(ad), trim_scale(ux),
          (select jsonb_agg(jsonb_build_array(h.i, e.value->0, e.value->1, e.value->2, e.value->3)) from jsonb_each(t.w) e join h on h.wh = e.key))
        else jsonb_build_array(t.d - p_from, k.i, n, b, a, r) end)
      from t join k using (pid, sku_id, seller, name)), '[]'::jsonb),
    'titles', coalesce((select jsonb_object_agg(product_id, t) from (
        select c.product_id, max(c.product_name) as t from public.sku_catalog c
        where c.country = p_site and c.product_id in (select pid from k where pid <> '')
        group by 1) q where t is not null), '{}'::jsonb))
$$;
revoke all on function public.prod_day_read(text, date, date, boolean) from public, anon, authenticated;
grant execute on function public.prod_day_read(text, date, date, boolean) to service_role;

create or replace function public.prod_day_init()
returns int language plpgsql security definer set search_path = '' set work_mem = '32MB' as $$
declare t0 timestamptz := clock_timestamp(); r record; n int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return -1; end if;
  for r in
    select m.site, m.ym from public.fin_month_facts m join public.fin_shops s on s.site = m.site and s.enabled
    where m.ym >= '2026-08' and m.ym <> 'pending' and m.locked_at is null
      and (m.doc#>>'{orders,orders}')::int > 0
      and not exists (select 1 from public.prod_day p where p.site = m.site and p.d >= (m.ym || '-01')::date and p.d < (m.ym || '-01')::date + interval '1 month' and p.pid = '')
    order by m.ym desc, m.site
  loop
    perform public.fin_refresh_month(r.site, r.ym);
    n := n + 1;
    exit when clock_timestamp() - t0 > interval '20 seconds';
  end loop;
  return n;
end $$;
revoke all on function public.prod_day_init() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'prod-day-init') then perform cron.unschedule('prod-day-init'); end if;
  perform cron.schedule('prod-day-init', '* * * * *', format(
    $j$set statement_timeout = '8min'; select case when now() > %L::timestamptz then cron.unschedule('prod-day-init') when public.prod_day_init() = 0 then cron.unschedule('prod-day-init') end$j$,
    now() + interval '1 hour'));
end $$;

-- 应返回 1 行：prod-day-init，active = true
select jobname, active from cron.job where jobname = 'prod-day-init';
-- 回退：重跑 20261227200000 里 fin_refresh_month 的定义（到 grant 那行为止），再 drop function public.prod_day_read(text,date,date,boolean), public.prod_day_init(); drop table public.prod_day;
