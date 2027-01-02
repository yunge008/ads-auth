-- Shopee 接口第二步：订单、结算、到账入库（0102.886）。说明见 docs/SHOPEE_API.md。
-- 只新建 shopee_ 开头的表和函数、给 shopee_shops 加一列、加 2 个定时任务；不改营收利润表现有数据。先跑本文件，再 Publish；发布后自动开始读取。可重复执行。

alter table public.shopee_shops add column if not exists sync boolean not null default false;   -- 订单、结算是否入库
update public.shopee_shops set sync = true where shop_id in (1152476473, 1190818000);           -- 先做 ARTPHRO.PH、artphro.th
-- Shopee 已关停的市场：不再读取、不提醒
update public.shopee_shops set status = 'OFFLINE', region = case shop_id when 1333252619 then 'CO' else 'CL' end, last_error = null
  where shop_id in (1333252619, 1333279435);

create table if not exists public.shopee_orders (
  shop_id bigint not null references public.shopee_shops(shop_id) on delete cascade,
  sn text not null,
  d date not null,                  -- 订单号前 6 位 = 站点当地创建日
  st text, ct timestamptz,
  doc jsonb,                        -- 订单：付款、取消、履约、发货、SKU（不含买家、地址）；0 和空值不存
  esc jsonb, esc_at timestamptz,    -- 结算明细（本币）；0 和空值不存
  rel timestamptz, pay numeric,     -- 拨款时间、拨款金额；空 = 还没拨款
  updated_at timestamptz not null default now(),
  primary key (shop_id, sn)
);
create index if not exists shopee_orders_d on public.shopee_orders (shop_id, d);
create index if not exists shopee_orders_rel on public.shopee_orders (shop_id, rel) where rel is not null;
create table if not exists public.shopee_payouts (
  shop_id bigint not null references public.shopee_shops(shop_id) on delete cascade,
  pid text not null,                -- 到账时间-结算金额
  at timestamptz not null, cur text, amount numeric not null, to_cur text, to_amount numeric, rate numeric, via text,
  orders int not null default 0, order_sum numeric not null default 0,   -- 其中订单收入
  updated_at timestamptz not null default now(), primary key (shop_id, pid)
);
-- 到账里不是订单收入的行：调整、广告扣款、售后退款等
create table if not exists public.shopee_bills (
  shop_id bigint not null, pid text not null, n int not null,
  sn text not null default '', amount numeric not null, type text not null default '', head text not null default '', scene text not null default '', level text not null default '', remark text not null default '',
  primary key (shop_id, pid, n), foreign key (shop_id, pid) references public.shopee_payouts(shop_id, pid) on delete cascade
);
-- 读取任务：cnt 只数单量 / ord 按创建时间 / upd 按更新时间 / inc 按拨款时间 / pay 到账
create table if not exists public.shopee_jobs (
  id bigint generated always as identity primary key,
  shop_id bigint not null references public.shopee_shops(shop_id) on delete cascade,
  kind text not null check (kind in ('cnt','ord','upd','inc','pay')),
  t0 timestamptz not null, t1 timestamptz not null, prio int not null,
  cursor text not null default '', n int not null default 0, doc jsonb not null default '{}',
  status text not null default 'todo' check (status in ('todo','done','bad')), tries int not null default 0, err text,
  lease timestamptz, updated_at timestamptz not null default now(), unique (shop_id, kind, t0, t1)
);

do $$ declare t text; begin
  foreach t in array array['shopee_orders','shopee_payouts','shopee_bills','shopee_jobs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- 排历史任务：14 天一段，近的先做
create or replace function public.shopee_seed(p_shop bigint, p_kinds text[], p_from date)
returns int language sql security definer set search_path = '' as $$
  with w as (select g as t0, least(g + interval '14 days', date_trunc('hour', now())) as t1
      from generate_series(p_from::timestamp at time zone 'Asia/Singapore', now() - interval '1 hour', interval '14 days') g),
  i as (insert into public.shopee_jobs (shop_id, kind, t0, t1, prio)
    select p_shop, k, t0, t1, case when k = 'cnt' then 10 else 100 + 10 * (now()::date - t0::date) + array_position(array['ord','inc','pay'], k) end
    from w, unnest(p_kinds) k
    where not exists (select 1 from public.shopee_jobs j where j.shop_id = p_shop and j.kind = k and j.prio >= 10 and j.t0 = w.t0)
    returning 1)
  select count(*)::int from i;
$$;
-- 取下一个任务；同一时间只跑一个
create or replace function public.shopee_claim()
returns setof public.shopee_jobs language plpgsql security definer set search_path = '' as $$
begin
  if not pg_try_advisory_xact_lock(hashtext('shopee_claim')) or exists (select 1 from public.shopee_jobs where status = 'todo' and lease > now()) then return; end if;
  return query update public.shopee_jobs j set lease = now() + interval '90 seconds', tries = j.tries + 1, updated_at = now()
    where j.id = (select x.id from public.shopee_jobs x where x.status = 'todo' order by x.prio, x.id limit 1) returning j.*;
end $$;
create or replace function public.shopee_put(p_shop bigint, p_rows jsonb)
returns int language sql security definer set search_path = '' as $$
  with i as (insert into public.shopee_orders as o (shop_id, sn, d, st, ct, doc, esc, esc_at)
    select p_shop, r->>'sn', to_date('20' || left(r->>'sn', 6), 'YYYYMMDD'), r->>'st', to_timestamp((r->>'ct')::bigint), nullif(r->'doc', 'null'), nullif(r->'esc', 'null'), case when nullif(r->'esc', 'null') is not null then now() end
    from jsonb_array_elements(p_rows) r
    on conflict (shop_id, sn) do update set st = coalesce(excluded.st, o.st), ct = coalesce(excluded.ct, o.ct), doc = coalesce(excluded.doc, o.doc),
      esc = coalesce(excluded.esc, o.esc), esc_at = coalesce(excluded.esc_at, o.esc_at), updated_at = now()
    where (coalesce(excluded.st, o.st), coalesce(excluded.doc, o.doc), coalesce(excluded.esc, o.esc)) is distinct from (o.st, o.doc, o.esc)
      or (excluded.esc is not null and o.rel >= o.esc_at)
    returning 1) select count(*)::int from i;
$$;
-- 记拨款时间，返回还要重读结算明细的订单（没有，或是拨款前读的）
create or replace function public.shopee_release(p_shop bigint, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  insert into public.shopee_orders as o (shop_id, sn, d, rel, pay)
    select p_shop, r->>'sn', to_date('20' || left(r->>'sn', 6), 'YYYYMMDD'), to_timestamp((r->>'rel')::bigint), (r->>'pay')::numeric from jsonb_array_elements(p_rows) r
    on conflict (shop_id, sn) do update set rel = excluded.rel, pay = excluded.pay, updated_at = now() where (o.rel, o.pay) is distinct from (excluded.rel, excluded.pay);
  return (select coalesce(jsonb_agg(o.sn), '[]') from public.shopee_orders o join jsonb_array_elements(p_rows) r on o.sn = r->>'sn'
    where o.shop_id = p_shop and (o.esc is null or o.esc_at <= o.rel));
end $$;
-- 存到账的一页明细并前移断点；p_first = 这笔到账从头读
create or replace function public.shopee_bill_page(p_job bigint, p_shop bigint, p_pid text, p_first boolean, p_rows jsonb, p_orders int, p_sum numeric, p_cursor text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if p_first then
    delete from public.shopee_bills where shop_id = p_shop and pid = p_pid;
    update public.shopee_payouts set orders = 0, order_sum = 0 where shop_id = p_shop and pid = p_pid;
  end if;
  select coalesce(max(n), 0) into v_n from public.shopee_bills where shop_id = p_shop and pid = p_pid;
  insert into public.shopee_bills select p_shop, p_pid, v_n + i, coalesce(r->>'sn', ''), (r->>'amount')::numeric, coalesce(r->>'type', ''), coalesce(r->>'head', ''), coalesce(r->>'scene', ''), coalesce(r->>'level', ''), coalesce(r->>'remark', '')
    from jsonb_array_elements(p_rows) with ordinality x(r, i);
  update public.shopee_payouts set orders = orders + p_orders, order_sum = order_sum + p_sum, updated_at = now() where shop_id = p_shop and pid = p_pid;
  update public.shopee_jobs set cursor = p_cursor, n = n + p_orders + jsonb_array_length(p_rows), lease = now() + interval '90 seconds', tries = 0, err = null, updated_at = now() where id = p_job;
end $$;
revoke all on function public.shopee_seed(bigint, text[], date), public.shopee_claim(), public.shopee_put(bigint, jsonb), public.shopee_release(bigint, jsonb), public.shopee_bill_page(bigint, bigint, text, boolean, jsonb, int, numeric, text) from public, anon, authenticated;
grant execute on function public.shopee_seed(bigint, text[], date), public.shopee_claim(), public.shopee_put(bigint, jsonb), public.shopee_release(bigint, jsonb), public.shopee_bill_page(bigint, bigint, text, boolean, jsonb, int, numeric, text) to service_role;
select public.ai_reader_refresh_grants();

-- 单量：全部能读的店近 12 个月；入库：只有 sync 的店，2026-01 起（拨款从 2025-12-28，上一年的单也会在 1 月拨款）
select shop_id, region, shop_name, sync, public.shopee_seed(shop_id, array['cnt'], '2026-01-03')
  + case when sync then public.shopee_seed(shop_id, array['ord'], '2026-01-01') + public.shopee_seed(shop_id, array['inc','pay'], '2025-12-28') else 0 end as 任务数
from public.shopee_shops where coalesce(status, '') <> 'OFFLINE' order by sync desc, region;

-- 每日增量：04:44–04:58 每 2 分钟一轮（接在 shopee-daily 后，不另外唤醒）。
-- 历史：10:00–17:59 每分钟一轮，没有待办就自己注销；数据库有语句跑了超过 60 秒就跳过
create or replace function public.shopee_backfill_tick(p_cmd text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.shopee_jobs where status = 'todo') then perform cron.unschedule('shopee-backfill'); return '全部读完'; end if;
  if exists (select 1 from public.shopee_jobs where status = 'todo' and lease > now())
    or exists (select 1 from pg_catalog.pg_stat_activity where state = 'active' and backend_type in ('client backend', 'pg_cron') and pid <> pg_backend_pid() and query_start < now() - interval '60 seconds') then return '忙，跳过'; end if;
  execute p_cmd; return '已触发';
end $$;
revoke all on function public.shopee_backfill_tick(text) from public, anon, authenticated, service_role;
do $$
declare c text; v_job text;
begin
  select command into c from cron.job where jobname = 'shopee-daily';
  if c is null or c !~ '/api/public/hooks/shopee-cron' then raise exception '找不到定时任务 shopee-daily'; end if;
  c := replace(c, '/api/public/hooks/shopee-cron', '/api/public/hooks/shopee-sync-cron');
  foreach v_job in array array['shopee-sync', 'shopee-backfill'] loop
    if exists (select 1 from cron.job where jobname = v_job) then perform cron.unschedule(v_job); end if;
  end loop;
  perform cron.schedule('shopee-sync', '44-58/2 20 * * *', replace(c, '''shopee-daily''', '''shopee-sync'''));
  c := replace(c, '''shopee-daily''', '''shopee-backfill''');
  perform cron.schedule('shopee-backfill', '* 2-9 * * *', format('select public.shopee_backfill_tick(%L)', c));
  perform public.shopee_backfill_tick(c);
end $$;

-- 应返回 3 行
select jobname, schedule, active from cron.job where jobname like 'shopee-%' order by 1;
-- 停止：select cron.unschedule(jobname) from cron.job where jobname in ('shopee-sync','shopee-backfill');
-- 回退：先停止，再 drop table public.shopee_bills, public.shopee_payouts, public.shopee_orders, public.shopee_jobs; drop function public.shopee_seed(bigint,text[],date), public.shopee_claim(), public.shopee_put(bigint,jsonb), public.shopee_release(bigint,jsonb), public.shopee_bill_page(bigint,bigint,text,boolean,jsonb,int,numeric,text), public.shopee_backfill_tick(text);
