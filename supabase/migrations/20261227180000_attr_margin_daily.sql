-- 1227.821：预估毛利改为每天早上算好存库，页面打开直接显示。先 Publish 再跑本文件，可重复执行。
-- ① 函数：上限 120 → 300 秒（PH 线上约 100 秒，撞过上限）；已结算完的月份不再重复读订单；同一站点×月份不重复算
create or replace function public.attr_margin_pull(p_site text, p_month text)
returns void language plpgsql security definer
set search_path = '' set statement_timeout = '300s' set work_mem = '64MB' as $$
declare
  shop public.fin_shops;
  t0 timestamptz; t1 timestamptz; r0 timestamptz := now() - interval '45 days'; r1 timestamptz := now() - interval '15 days';
  v_run uuid; v_orders jsonb; v_ads jsonb; v_keep boolean;
begin
  select * into strict shop from public.fin_shops where site = p_site;
  t0 := (p_month || '-01')::timestamp at time zone shop.tz;
  t1 := ((p_month || '-01')::date + interval '1 month')::timestamp at time zone shop.tz;

  -- 月底满 20 天基本结算完，直接用本月实际结算，不再读参照窗口（少读一半订单）
  if t1 < now() - interval '20 days' then r0 := null; r1 := null; end if;
  -- 同一 站点×月份 同时只算一份：后来的等前一份算完，直接用它的结果
  perform pg_advisory_xact_lock(hashtextextended('attr_margin|' || p_site || '|' || p_month, 0));

  select id into v_run from public.attribution_runs where month = p_month and status = 'READY' order by finished_at desc nulls last limit 1;

  if exists (select 1 from public.attr_margin where site = p_site and month = p_month and run_id = v_run and orders_at > clock_timestamp() - interval '10 minutes') then return; end if;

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

  -- 订单不用再读的两种情况，保留原来那份：①营收利润表已锁定该月（订单明细会删）②已按实际结算，且月底满 25 天后读过一次
  select exists (select 1 from public.attr_margin m where m.site = p_site and m.month = p_month and m.orders is not null and (
    m.result->>'actual' = 'true' and m.orders_at >= t1 + interval '25 days'
    or exists (select 1 from public.fin_month_facts f where f.site = p_site and f.ym = p_month and f.locked_at is not null))) into v_keep;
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

-- ② 定时：新加坡 07:11–07:29（07:00 归因快照后）、08:01–08:59（补算），每 2 分钟一次，每次最多算 2 个；没有要算的就空返回
-- ③ 一次性补齐 2026-08 起的历史月份：每 2 分钟一次，补完或满 3 小时自动删除
do $$
declare
  post text := format('net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{"action":"cron"}''::jsonb, timeout_milliseconds := 320000)',
    'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/attr-margin');
begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('attr-margin-daily', 'attr-margin-daily-2', 'attr-margin-init');
  perform cron.schedule('attr-margin-daily', '11-29/2 23 * * *', format('select public.cron_log_req(''attr-margin-daily'', %s);', post));
  perform cron.schedule('attr-margin-daily-2', '1-59/2 0 * * *', format('select public.cron_log_req(''attr-margin-daily-2'', %s);', post));
  perform cron.schedule('attr-margin-init', '*/2 * * * *', format(
    'select case when now() > %L::timestamptz or (select count(*) from public.attr_margin where result is not null) >= (select count(*) from public.fin_shops where enabled) * (select count(distinct month) from public.attribution_runs where status = ''READY'' and month >= ''2026-08'') then cron.unschedule(''attr-margin-init'')::text else public.cron_log_req(''attr-margin-init'', %s)::text end;',
    now() + interval '3 hours', post));
end $$;

-- 应返回 3 行
select jobname, schedule, active from cron.job where jobname like 'attr-margin%' order by 1;
-- 回退：select cron.unschedule(jobname) from cron.job where jobname like 'attr-margin%';（页面退回打开时算；函数不用回退）
