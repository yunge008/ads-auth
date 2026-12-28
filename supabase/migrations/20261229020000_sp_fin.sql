-- SP（Shopee PH / TH）营收利润表，第一步：上传文件汇总（负责人 2026-12-28）。说明见 docs/SP_FIN.md。
-- 只新建 sp_ 开头的表和函数，不改现有表；回退见文件末尾。
-- 订单行标志位 flags：2 已发货 4 已取消 8/16 履约方式（1 跨境 2 Full 3 3PF）32 变体名写明刻字 64/128 付款（1 没付款 2 PH 分不清 3 货到付款）256 有退货退款状态；汇总时另加 1 = 有结算

create table if not exists public.sp_batches (
  id int generated always as identity primary key,
  site text not null check (site in ('PH','TH')),
  kind text not null check (kind in ('fin','ord')),
  key text not null,                        -- fin = 拨款日 YYYY-MM-DD；ord = 订单创建月 YYYY-MM
  source text not null default 'upload' check (source in ('upload','api')),
  status text not null default 'staging' check (status in ('staging','ready','active','replaced')),
  file text not null,
  hash text not null,
  lines int not null,
  off_chain boolean not null default false, -- 不进结算周期：调整整笔计入拨款日所在月
  meta jsonb not null default '{}',
  facts jsonb not null default '{}',        -- fin：{创建月: [行数, f0…f39 合计]}
  created_by text not null default '', created_at timestamptz not null default now(),
  activated_at timestamptz, replaced_at timestamptz, pruned_at timestamptz
);
create unique index if not exists sp_batches_active on public.sp_batches (site, kind, key) where status = 'active';

create table if not exists public.sp_order_lines (
  batch_id int not null references public.sp_batches(id) on delete cascade,
  line int not null,
  order_id text not null, d date not null, sku text not null, qty numeric not null, flags smallint not null,
  v numeric, sub numeric, act numeric, est numeric,   -- 订单级金额，只在该订单第一行
  primary key (batch_id, line)
);
create table if not exists public.sp_income_lines (
  batch_id int not null references public.sp_batches(id) on delete cascade,
  line int not null,
  order_id text not null, d date not null,
  f0 numeric, f1 numeric, f2 numeric, f3 numeric, f4 numeric, f5 numeric, f6 numeric, f7 numeric,
  f8 numeric, f9 numeric, f10 numeric, f11 numeric, f12 numeric, f13 numeric, f14 numeric, f15 numeric,
  f16 numeric, f17 numeric, f18 numeric, f19 numeric, f20 numeric, f21 numeric, f22 numeric, f23 numeric,
  f24 numeric, f25 numeric, f26 numeric, f27 numeric, f28 numeric, f29 numeric, f30 numeric, f31 numeric,
  f32 numeric, f33 numeric, f34 numeric, f35 numeric, f36 numeric, f37 numeric, f38 numeric, f39 numeric,
  primary key (batch_id, line)
);
create index if not exists sp_income_order on public.sp_income_lines (order_id);
create table if not exists public.sp_adjustments (
  batch_id int not null references public.sp_batches(id) on delete cascade,
  line int not null,
  dim text not null, order_id text not null, fee_type text not null, scene text not null, amount numeric not null, note text not null,
  primary key (batch_id, line)
);
-- 月度订单事实：明细清理后仍可改汇率、成本重算
create table if not exists public.sp_order_facts (
  site text not null, ym text not null, batch_id int references public.sp_batches(id),
  doc jsonb not null default '{"ord":[],"sku":[]}', dirty boolean not null default true, pruned boolean not null default false,
  refreshed_at timestamptz, primary key (site, ym)
);
create table if not exists public.sp_locks (
  site text not null, ym text not null, source text not null check (source in ('calc','feishu')),
  result jsonb not null, costs jsonb, locked_at timestamptz not null default now(), locked_by text not null default '',
  primary key (site, ym)
);
-- 估算结算汇率：拨款日落在区间内用它，不看飞书 USD
create table if not exists public.sp_rates (
  site text not null, from_day date not null, to_day date, rate numeric not null check (rate > 0), primary key (site, from_day)
);
insert into public.sp_rates values
  ('PH','2026-09-01','2026-10-31',63.91), ('TH','2026-09-01','2026-10-31',33.73),
  ('PH','2026-11-01',null,64.26), ('TH','2026-11-01',null,34.09)
on conflict do nothing;
create table if not exists public.sp_ad_days (
  site text not null check (site in ('PH','TH')), day date not null, usd numeric not null check (usd >= 0),
  file text not null default '', updated_by text not null default '', updated_at timestamptz not null default now(), primary key (site, day)
);
-- 飞书「SP财务回款」「SP广告费实际消耗」上次读到的内容
create table if not exists public.sp_feishu_snapshot (id int primary key check (id = 1), data jsonb not null, synced_at timestamptz not null default now());

do $$ declare t text; begin
  foreach t in array array['sp_batches','sp_order_lines','sp_income_lines','sp_adjustments','sp_order_facts','sp_locks','sp_rates','sp_ad_days','sp_feishu_snapshot'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- 这份结算文件和其他现用文件有多少相同订单（全周期文件与本轮文件会重复）
create or replace function public.sp_overlap(p_batch int)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'key', o.key, 'file', o.file, 'orders', c.n, 'lines', o.lines) order by o.key), '[]')
  from (select i2.batch_id, count(distinct i2.order_id) as n from public.sp_income_lines i1
        join public.sp_income_lines i2 on i2.order_id = i1.order_id and i2.batch_id <> i1.batch_id
        where i1.batch_id = p_batch group by 1) c
  join public.sp_batches o on o.id = c.batch_id and o.status = 'active'
  join public.sp_batches b on b.id = p_batch and o.site = b.site and o.key <> b.key;
$$;

-- 上传完一份：核行数、汇总结算金额，返回与现用版本的差异、与其他结算文件重复的订单数
create or replace function public.sp_stage_done(p_batch int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.sp_batches; n int; v_facts jsonb := '{}'; v_old jsonb; v_over jsonb;
begin
  select * into b from public.sp_batches where id = p_batch and status in ('staging','ready') for update;
  if not found then raise exception '这份上传已失效，重新上传'; end if;
  if b.kind = 'fin' then
    select count(*) into n from public.sp_income_lines where batch_id = p_batch;
    select coalesce(jsonb_object_agg(ym, a), '{}') into v_facts from (
      select to_char(d, 'YYYY-MM') as ym, jsonb_build_array(count(*), coalesce(sum(f0),0), coalesce(sum(f1),0), coalesce(sum(f2),0), coalesce(sum(f3),0), coalesce(sum(f4),0), coalesce(sum(f5),0), coalesce(sum(f6),0), coalesce(sum(f7),0), coalesce(sum(f8),0), coalesce(sum(f9),0), coalesce(sum(f10),0), coalesce(sum(f11),0), coalesce(sum(f12),0), coalesce(sum(f13),0), coalesce(sum(f14),0), coalesce(sum(f15),0), coalesce(sum(f16),0), coalesce(sum(f17),0), coalesce(sum(f18),0), coalesce(sum(f19),0), coalesce(sum(f20),0), coalesce(sum(f21),0), coalesce(sum(f22),0), coalesce(sum(f23),0), coalesce(sum(f24),0), coalesce(sum(f25),0), coalesce(sum(f26),0), coalesce(sum(f27),0), coalesce(sum(f28),0), coalesce(sum(f29),0), coalesce(sum(f30),0), coalesce(sum(f31),0), coalesce(sum(f32),0), coalesce(sum(f33),0), coalesce(sum(f34),0), coalesce(sum(f35),0), coalesce(sum(f36),0), coalesce(sum(f37),0), coalesce(sum(f38),0), coalesce(sum(f39),0)) as a
      from public.sp_income_lines where batch_id = p_batch group by 1) x;
    if (select count(*) from public.sp_adjustments where batch_id = p_batch) <> coalesce((b.meta->>'adjust_lines')::int, 0) then
      raise exception '调整明细没传完，重新上传';
    end if;
    v_over := public.sp_overlap(p_batch);
  else
    select count(*) into n from public.sp_order_lines where batch_id = p_batch;
  end if;
  if n <> b.lines then raise exception '应有 % 行，实际收到 % 行，重新上传', b.lines, n; end if;
  update public.sp_batches set facts = v_facts, status = 'ready' where id = p_batch;
  select to_jsonb(o) - 'facts' into v_old from public.sp_batches o where o.site = b.site and o.kind = b.kind and o.key = b.key and o.status = 'active';
  return jsonb_build_object('id', p_batch, 'old', v_old, 'overlap', coalesce(v_over, '[]'));
end $$;

-- 一次确认整批：p_new 生效，同 站点+类型+键 的旧版本和 p_replace 转为旧版本；任何一步出错全部回滚。返回要重算的 站点×月
create or replace function public.sp_activate(p_new int[], p_replace int[], p_off int[], p_by text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_touch int[]; v_dirty jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('sp_activate'));
  if exists (select 1 from unnest(p_new) x left join public.sp_batches b on b.id = x where b.id is null or b.status not in ('ready','replaced') or b.pruned_at is not null) then
    raise exception '有文件已失效或明细已清理，重新上传';
  end if;
  if exists (select 1 from public.sp_batches where id = any(p_new) group by site, kind, key having count(*) > 1) then
    raise exception '同一站点同一日期有两份文件，只能选一份';
  end if;
  -- 结算明细已清理的月份分不清哪些单已结算，不能再换订单表
  if exists (select 1 from public.sp_batches b where b.id = any(p_new) and b.kind = 'ord' and
      (select coalesce(sum((x.facts->b.key->>0)::int), 0) from public.sp_batches x where x.site = b.site and x.kind = 'fin' and x.status = 'active') >
      (select count(*) from public.sp_income_lines i join public.sp_batches x on x.id = i.batch_id
        where x.site = b.site and x.status = 'active' and i.d >= (b.key || '-01')::date and i.d < (b.key || '-01')::date + interval '1 month')) then
    raise exception '该月结算明细已清理（只留 6 个月），订单表不能再换';
  end if;
  update public.sp_batches o set status = 'replaced', replaced_at = now()
    where o.status = 'active' and not (o.id = any(p_new)) and (o.id = any(p_replace)
      or exists (select 1 from public.sp_batches n where n.id = any(p_new) and n.site = o.site and n.kind = o.kind and n.key = o.key));
  select array_agg(id) into v_touch from public.sp_batches where id = any(p_new) or replaced_at = now();
  update public.sp_batches set status = 'active', activated_at = now(), replaced_at = null, off_chain = id = any(p_off)
    where id = any(p_new) and status = 'ready';
  update public.sp_batches set status = 'active', activated_at = now(), replaced_at = null where id = any(p_new) and status = 'replaced';

  -- 订单表换版本：换批次；被撤下又没有新版本的月份删掉
  insert into public.sp_order_facts (site, ym, batch_id)
    select site, key, id from public.sp_batches where id = any(p_new) and kind = 'ord'
    on conflict (site, ym) do update set batch_id = excluded.batch_id, dirty = true, pruned = false;
  delete from public.sp_order_facts f using public.sp_batches b where b.id = f.batch_id and b.status <> 'active';
  -- 结算文件变了：涉及的订单创建月要重看哪些单已结算
  update public.sp_order_facts f set dirty = true
    from public.sp_batches b where b.id = any(v_touch) and b.kind = 'fin' and b.site = f.site and b.facts ? f.ym and not f.pruned;
  select coalesce(jsonb_agg(jsonb_build_array(site, ym) order by site, ym), '[]') into v_dirty from public.sp_order_facts where dirty and not pruned;
  return jsonb_build_object('dirty', v_dirty);
end $$;

-- 重算一个 站点×月 的订单事实
create or replace function public.sp_refresh_month(p_site text, p_ym text)
returns void language plpgsql security definer set search_path = '' set work_mem = '16MB' as $$
declare v_batch int; v_doc jsonb;
begin
  select batch_id into v_batch from public.sp_order_facts where site = p_site and ym = p_ym and not pruned for update;
  if not found then return; end if;
  with l as (
    select o.*, (o.flags | case when exists (
      select 1 from public.sp_income_lines i join public.sp_batches b on b.id = i.batch_id
      where i.order_id = o.order_id and b.status = 'active' and b.site = p_site) then 1 else 0 end)::int as fl
    from public.sp_order_lines o where o.batch_id = v_batch
  ), l2 as materialized (select * from l)
  select jsonb_build_object(
    'ord', (select coalesce(jsonb_agg(jsonb_build_array(f, n, v, sub, act, est)), '[]') from (
      select fl & ~32 as f, count(*) as n, sum(v) as v, sum(sub) as sub, sum(act) as act, sum(est) as est from l2 where v is not null group by 1) x),
    'sku', (select coalesce(jsonb_agg(jsonb_build_array(sku, f, q)), '[]') from (
      select sku, fl & ~256 as f, sum(qty) as q from l2 group by 1, 2) y)) into v_doc;
  update public.sp_order_facts set doc = v_doc, dirty = false, refreshed_at = now() where site = p_site and ym = p_ym;
end $$;

-- 页面一次取齐（避开接口单次 1000 行上限）
create or replace function public.sp_panel()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'batches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'site', b.site, 'paydate', b.key, 'file', b.file, 'off_chain', b.off_chain, 'source', b.source,
        'summary', b.meta->'summary', 'order_max', b.meta->>'order_max', 'facts', b.facts, 'at', b.activated_at,
        'adjust', (select coalesce(jsonb_agg(jsonb_build_object('scene', a.scene, 'amount', a.amount, 'order_id', a.order_id, 'note', a.note) order by a.line), '[]') from public.sp_adjustments a where a.batch_id = b.id))
      order by b.site, b.key), '[]') from public.sp_batches b where b.status = 'active' and b.kind = 'fin'),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object('site', f.site, 'ym', f.ym, 'doc', f.doc, 'at', f.refreshed_at, 'file', b.file, 'pruned', f.pruned) order by f.site, f.ym), '[]')
      from public.sp_order_facts f join public.sp_batches b on b.id = f.batch_id where f.refreshed_at is not null and f.ym >= to_char(now() - interval '36 months', 'YYYY-MM')),
    'dirty', (select coalesce(jsonb_agg(jsonb_build_array(site, ym) order by site, ym), '[]') from public.sp_order_facts where dirty and not pruned),
    'rates', (select coalesce(jsonb_agg(jsonb_build_object('site', site, 'from', from_day, 'to', to_day, 'rate', rate) order by site, from_day), '[]') from public.sp_rates),
    'adDays', (select coalesce(jsonb_agg(x), '[]') from (select site, to_char(day, 'YYYY-MM') as ym, count(*) as days, sum(usd) as usd from public.sp_ad_days group by 1, 2) x),
    'locks', (select coalesce(jsonb_agg(to_jsonb(l)), '[]') from public.sp_locks l)
  )
$$;

-- 每月清理：订单创建月早于 6 个月前的明细；没确认的上传 1 天；旧版本明细 30 天。汇总、调整、锁定结果都留着
create or replace function public.sp_prune(p_today date default (now() at time zone 'Asia/Singapore')::date)
returns text language plpgsql security definer set search_path = '' as $$
declare v_cut date := (date_trunc('month', p_today) - interval '6 months')::date; r record; a int := 0; b int := 0; c int;
begin
  delete from public.sp_batches where status in ('staging','ready') and created_at < now() - interval '1 day';
  for r in select id from public.sp_batches where status = 'replaced' and replaced_at < now() - interval '30 days' and pruned_at is null loop
    delete from public.sp_order_lines where batch_id = r.id;
    delete from public.sp_income_lines where batch_id = r.id;
    update public.sp_batches set pruned_at = now() where id = r.id;
  end loop;
  for r in select f.site, f.ym, f.batch_id, f.dirty from public.sp_order_facts f where not f.pruned and f.ym < to_char(v_cut, 'YYYY-MM') loop
    if r.dirty then perform public.sp_refresh_month(r.site, r.ym); end if;
    delete from public.sp_order_lines where batch_id = r.batch_id;
    get diagnostics c = row_count; a := a + c;
    update public.sp_order_facts set pruned = true where site = r.site and ym = r.ym;
    update public.sp_batches set pruned_at = now() where id = r.batch_id;
  end loop;
  delete from public.sp_income_lines where d < v_cut;
  get diagnostics b = row_count;
  return format('订单行 %s 结算行 %s', a, b);
end $$;

revoke all on function public.sp_overlap(int), public.sp_stage_done(int), public.sp_activate(int[],int[],int[],text), public.sp_refresh_month(text,text), public.sp_panel(), public.sp_prune(date) from public, anon, authenticated;
grant execute on function public.sp_overlap(int), public.sp_stage_done(int), public.sp_activate(int[],int[],int[],text), public.sp_refresh_month(text,text), public.sp_panel(), public.sp_prune(date) to service_role;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'sp-prune') then perform cron.unschedule('sp-prune'); end if;
  -- 9 日 23:55 UTC = 10 日新加坡 07:55，在 fin-prune（8、9 日）之后一天，已唤醒窗口内
  perform cron.schedule('sp-prune', '55 23 9 * *', $j$set statement_timeout = '8min'; select public.sp_prune()$j$);
end $$;

select jobname, schedule, active from cron.job where jobname = 'sp-prune';
-- 回退：select cron.unschedule('sp-prune'); drop function public.sp_prune(date), public.sp_panel(), public.sp_refresh_month(text,text), public.sp_activate(int[],int[],int[],text), public.sp_stage_done(int), public.sp_overlap(int);
--       drop table public.sp_feishu_snapshot, public.sp_ad_days, public.sp_rates, public.sp_locks, public.sp_order_facts, public.sp_adjustments, public.sp_income_lines, public.sp_order_lines, public.sp_batches;
