-- 归因结果「预估毛利」（负责人 12-25 批准）：每个 站点 × 月份 一行。口径见 docs/ATTR_MARGIN.md。
-- 库里只做汇总（订单按 商品×SKU×仓库、归因按 同事×商品），成本、汇率、费用由服务端读飞书快照后再乘。
-- 只新建 1 张表 + 1 个函数，不改归因、不改营收利润表，不新增定时任务（跟在每天 07:00 归因快照后面跑）。可重复跑。
create table if not exists public.attr_margin (
  site text not null,
  month text not null,
  orders jsonb,
  orders_at timestamptz,
  ads jsonb,
  run_id uuid,
  result jsonb,
  result_at timestamptz,
  primary key (site, month)
);
alter table public.attr_margin enable row level security;
revoke all on public.attr_margin from anon, authenticated;
grant all on public.attr_margin to service_role;

-- orders：
--   elapsed: 本月已过的比例（1 = 已过完）
--   cur / ref: [[商品ID, SKU ID, 商家SKU, SKU名(仅商家SKU为空时), 仓库, 单(订单×SKU), 件, 售价, 发货前没取消的单, 已结算单, 已结算件, 结算额, 财务收入, 财务退款], ...]（本币）
--     cur = 本月下单；ref = 现在往前 45～15 天下单（算取消、退款、费率）。都不含样品、不含未付款取消（非货到付款且没有付款时间）
--   smp: [[同事, SKU ID, 商家SKU, SKU名, 仓库, 件], ...]；smpf: [[同事, 样品单, 件, 已结算单, 结算额], ...]；同事为空 = 对不上，按 pieces 分
--   ref_smp: [已结算样品单, 结算额]；pieces: {同事: 本月登记发样件数}
-- orders_at = 最近一次汇总时间；result 由服务端算好存回
create or replace function public.attr_margin_pull(p_site text, p_month text)
returns void language plpgsql security definer
set search_path = '' set statement_timeout = '120s' set work_mem = '64MB' as $$
declare
  shop public.fin_shops;
  t0 timestamptz; t1 timestamptz; r0 timestamptz := now() - interval '45 days'; r1 timestamptz := now() - interval '15 days';
  v_run uuid; v_orders jsonb; v_ads jsonb; v_keep boolean;
begin
  select * into strict shop from public.fin_shops where site = p_site;
  t0 := (p_month || '-01')::timestamp at time zone shop.tz;
  t1 := ((p_month || '-01')::date + interval '1 month')::timestamp at time zone shop.tz;

  select id into v_run from public.attribution_runs where month = p_month and status = 'READY' order by finished_at desc nulls last limit 1;

  -- 归因份额摊到商品：快照行没有商品 ID，按 视频 + 昵称 + 类型 回到上传汇总，再按各商品的占比拆
  with r as materialized (
    select vid, coalesce(account_name,'') as a, coalesce(creative_type,'') as ct, bucket, coalesce(staff,'') as staff, coalesce(role,'') as role,
      sum(orders)::numeric as o, sum(gmv_usd) as g, sum(cost_usd) as c
    from public.attribution_run_rows where run_id = v_run and country = p_site
    group by 1,2,3,4,5,6
  ), a as materialized (
    select x.vid, coalesce(x.account_name,'') as a, coalesce(x.creative_type,'') as ct, coalesce(x.product_id,'') as pid,
      sum(x.orders)::numeric as o, sum(x.gmv_usd) as g, sum(x.cost_usd) as c
    from public.ad_upload_agg x
    where x.upload_id in (select id from public.ad_uploads where month = p_month and country = p_site and status = 'READY')
      and (x.orders > 0 or x.cost > 0 or x.gross_revenue > 0)
    group by 1,2,3,4
  ), t as (
    select *, sum(o) over w as so, sum(g) over w as sg, sum(c) over w as sc from a window w as (partition by vid, a, ct)
  ), m as (
    select r.bucket, r.staff, r.role, coalesce(t.pid,'') as pid,
      sum(case when t.so > 0 then r.o * t.o / t.so when t.vid is null then r.o else 0 end) as o,
      sum(case when t.sg > 0 then r.g * t.g / t.sg when t.vid is null then r.g else 0 end) as g,
      sum(case when t.sc > 0 then r.c * t.c / t.sc when t.vid is null then r.c else 0 end) as c
    from r left join t on t.vid = r.vid and t.a = r.a and t.ct = r.ct
    where r.o > 0 or r.g > 0 or r.c > 0
    group by 1,2,3,4
  )
  select coalesce(jsonb_agg(jsonb_build_array(bucket, staff, role, pid, round(o,3), round(g,4), round(c,4))), '[]'::jsonb) into v_ads from m;

  -- 营收利润表把该月锁定后订单明细会删：已经算过的就保留原来那份
  select exists (select 1 from public.fin_month_facts where site = p_site and ym = p_month and locked_at is not null)
     and exists (select 1 from public.attr_margin where site = p_site and month = p_month and orders is not null) into v_keep;
  if not v_keep then
    with wh as materialized (
      select e.key as id, e.value #>> '{}' as name
      from public.tts_sync_state st
      cross join lateral jsonb_each(case when jsonb_typeof(st.cursor) = 'object' then st.cursor else '{}'::jsonb end) e
      where st.shop_id = shop.shop_id and st.kind = 'warehouses'
    ), o as materialized (
      select t.order_id, t.create_time >= t0 and t.create_time < t1 as cur, t.create_time >= r0 and t.create_time < r1 as ref,
        (t.create_time at time zone shop.tz)::date as d,
        t.status is not distinct from 'CANCELLED' as canc,
        coalesce(nullif(t.raw->>'collection_time','0'),'') <> '' as shipped,
        coalesce(t.raw->>'is_cod','') <> 'true' and coalesce(nullif(t.raw->>'paid_time','0'),'') = '' as unpaid,
        coalesce(wh.name,'') as wh,
        (select jsonb_agg(jsonb_build_array(li->>'sku_id', li->>'seller_sku', li->>'sku_name', li->>'product_id', li->>'original_price', li->>'seller_discount'))
          from jsonb_array_elements(case when jsonb_typeof(t.raw->'line_items') = 'array' then t.raw->'line_items' else '[]'::jsonb end) li) as items
      from public.tts_orders t left join wh on wh.id = t.raw->>'warehouse_id'
      where t.shop_id = shop.shop_id and (t.create_time >= t0 and t.create_time < t1 or t.create_time >= r0 and t.create_time < r1)
    ), l as materialized (
      -- 一单里同一 SKU 合并成一行（= GMV Max 的订单数口径）
      select o.order_id, o.cur, o.ref, o.canc, o.shipped, o.unpaid, o.wh, coalesce(li->>0,'') as sku, max(coalesce(li->>3,'')) as pid,
        coalesce(min(li->>1),'') as seller, coalesce(min(li->>2),'') as name, count(*)::int as u,
        sum(coalesce((li->>4)::numeric,0)) as orig, sum(coalesce((li->>4)::numeric,0) - coalesce((li->>5)::numeric,0)) as g
      from o cross join lateral jsonb_array_elements(coalesce(o.items,'[]'::jsonb)) li
      group by 1,2,3,4,5,6,7,8
    ), tx as materialized (
      select o.order_id, sum(f.s) as s, sum(f.g) as g, sum(f.r) as r, bool_or(f.sale and f.g <> 0) as sale
      from o cross join lateral (
        select coalesce((x.raw->>'settlement_amount')::numeric,0) as s,
          coalesce((x.raw#>>'{revenue_breakdown,subtotal_before_discount_amount}')::numeric,0) + coalesce((x.raw#>>'{revenue_breakdown,seller_discount_amount}')::numeric,0) as g,
          coalesce((x.raw#>>'{revenue_breakdown,refund_subtotal_before_discount_amount}')::numeric,0) + coalesce((x.raw#>>'{revenue_breakdown,seller_discount_refund_amount}')::numeric,0) as r,
          coalesce(x.raw->>'type','ORDER') = 'ORDER' as sale
        from public.tts_finance_tx x where x.shop_id = shop.shop_id and x.order_id = o.order_id
        offset 0  -- 按订单逐个查索引
      ) f group by 1
    ), od as materialized (
      select q.*, tx.s, tx.g as fg, tx.r as fr, tx.sale
      from (select order_id, sum(orig) = 0 as smp, sum(g) as g, count(*) as k from l group by 1) q left join tx using (order_id)
    ), n as materialized (
      select l.cur, l.ref, l.pid, l.sku, l.seller, case when l.seller = '' then l.name else '' end as name, l.wh,
        count(*)::int as n, sum(l.u)::int as u, round(sum(l.g),2) as g,
        count(*) filter (where not (l.canc and not l.shipped))::int as nb,
        count(*) filter (where not (l.canc and not l.shipped) and od.sale)::int as ns,
        coalesce(sum(l.u) filter (where not (l.canc and not l.shipped) and od.sale),0)::int as us,
        round(coalesce(sum(od.s * x.sh),0),2) as s, round(coalesce(sum(od.fg * x.sh),0),2) as fg, round(coalesce(sum(od.fr * x.sh),0),2) as fr
      from l join od using (order_id)
      cross join lateral (select case when od.g <> 0 then l.g / od.g else 1.0 / od.k end as sh) x
      where not od.smp and not (l.canc and l.unpaid)
      group by 1,2,3,4,5,6,7
    ), reg as materialized (
      select distinct lower(btrim(ltrim(btrim(handle),'@'))) as h, staff_name, sample_date, btrim(coalesce(sku,'')) as sku
      from public.connection_material_registry
      where source_type = 'BD' and country = p_site and sample_date >= t0::date - 60 and coalesce(staff_name,'') <> ''
    ), ap as materialized (
      select distinct on (order_id) order_id, lower(btrim(ltrim(btrim(creator_handle),'@'))) as h
      from public.sample_applications where shop_id = shop.shop_id and order_id is not null order by order_id, application_id
    ), so as materialized (
      -- 样品单 → 申样单 → 达人 → 登记日最近的 BD
      select o.order_id, o.cur, o.ref, coalesce(ow.staff_name,'') as staff, od.s
      from o join od using (order_id) left join ap on ap.order_id = o.order_id and o.cur
      left join lateral (
        select reg.staff_name from reg where reg.h = ap.h and reg.h <> '' order by abs(reg.sample_date - o.d), reg.sample_date, reg.staff_name limit 1
      ) ow on true
      where od.smp and (not o.canc or o.shipped)
    )
    select jsonb_build_object(
      'elapsed', round(least(1, extract(epoch from now() - t0) / extract(epoch from t1 - t0))::numeric, 4),
      'cur', coalesce((select jsonb_agg(jsonb_build_array(pid,sku,seller,name,wh,n,u,g,nb,ns,us,s,fg,fr)) from
        (select pid,sku,seller,name,wh,sum(n) n,sum(u) u,sum(g) g,sum(nb) nb,sum(ns) ns,sum(us) us,sum(s) s,sum(fg) fg,sum(fr) fr from n where cur group by 1,2,3,4,5) z),'[]'::jsonb),
      'ref', coalesce((select jsonb_agg(jsonb_build_array(pid,sku,seller,name,wh,n,u,g,nb,ns,us,s,fg,fr)) from
        (select pid,sku,seller,name,wh,sum(n) n,sum(u) u,sum(g) g,sum(nb) nb,sum(ns) ns,sum(us) us,sum(s) s,sum(fg) fg,sum(fr) fr from n where ref group by 1,2,3,4,5) z),'[]'::jsonb),
      'smp', coalesce((select jsonb_agg(jsonb_build_array(staff,sku,seller,name,wh,u)) from
        (select so.staff,l.sku,l.seller,case when l.seller = '' then l.name else '' end as name,l.wh,sum(l.u) u from so join l using (order_id) where so.cur group by 1,2,3,4,5) z),'[]'::jsonb),
      'smpf', coalesce((select jsonb_agg(jsonb_build_array(staff,n,u,ns,s)) from
        (select so.staff,count(*) n,sum(q.u) u,count(so.s) ns,round(coalesce(sum(so.s),0),2) s from so join (select order_id,sum(u) u from l group by 1) q using (order_id) where so.cur group by 1) z),'[]'::jsonb),
      'ref_smp', (select jsonb_build_array(count(s),round(coalesce(sum(s),0),2)) from so where ref),
      'pieces', coalesce((select jsonb_object_agg(staff_name,p) from
        (select staff_name, sum(greatest(1,(select count(*) from regexp_split_to_table(sku,'[+＋]') q where q ~ '[0-9]'))) p
          from reg where sku <> '' and to_char(sample_date,'YYYY-MM') = p_month group by 1) z),'{}'::jsonb)
    ) into v_orders;
  end if;

  insert into public.attr_margin as m (site, month, orders, orders_at, ads, run_id) values (p_site, p_month, v_orders, now(), v_ads, v_run)
  on conflict (site, month) do update set orders = coalesce(excluded.orders, m.orders), orders_at = excluded.orders_at,
    ads = excluded.ads, run_id = excluded.run_id;
end $$;
revoke all on function public.attr_margin_pull(text, text) from public, anon, authenticated;
grant execute on function public.attr_margin_pull(text, text) to service_role;

select public.ai_reader_refresh_grants();
-- 应返回 1 行 ok
select 'ok' as result, to_regprocedure('public.attr_margin_pull(text,text)') is not null as fn;
-- 回退：drop function public.attr_margin_pull(text,text); drop table public.attr_margin;（页面三列显示「—」，其余不受影响）
