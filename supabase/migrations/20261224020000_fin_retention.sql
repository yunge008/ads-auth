-- 1224.758 财务数据保留期（负责人 12-24 定）：订单、结算原始明细留 6 个月，月汇总（fin_month_facts）留 2 年。
-- 现在执行不删任何数据；每月 8 日新加坡 07:50–07:59 清理（9 日同一时段补漏），首次实际删除 = 2027-03-08 删 2026-08。
-- 例：2027-03-08 → 保留 2026-09 起的明细；2026-08 先按最新明细重算一次、锁定，再删明细。同一步在一个事务里，失败就整步撤回。
-- 锁定后：页面照常显示；飞书里的成本、汇率、广告费、仓储费、税筹改了仍会重算毛利；订单和结算部分不再变，也查不到逐单明细。

alter table public.fin_month_facts add column if not exists locked_at timestamptz;

-- 锁定的月份明细已删，任何重算都会得到残缺结果 → 直接拦下更新（解锁：先把 locked_at 改为 null）
create or replace function public.fin_month_facts_keep_locked()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.locked_at is not null and new.locked_at is not null then return null; end if;
  return new;
end $$;
drop trigger if exists fin_month_facts_keep_locked on public.fin_month_facts;
create trigger fin_month_facts_keep_locked before update on public.fin_month_facts
  for each row execute function public.fin_month_facts_keep_locked();

-- 与现有版本唯一差别：起算月从固定 2026-08 改为「最近 6 个月 + 当月」，更早的和已锁定的不再重算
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
      from generate_series(greatest(date '2026-08-01', (v_this - interval '6 months')::date), v_this, interval '1 month') d
      union all select 'pending', true, null
    ) m
    left join public.fin_month_facts f on f.site = s.site and f.ym = m.ym
    where s.enabled
      and (select count(*) from public.tts_sync_state st where st.shop_id = s.shop_id and st.kind in ('orders','finance') and st.watermark is not null) = 2
      and f.locked_at is null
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

-- 每次处理一个「店铺 × 月份」；返回处理了哪个，没有可处理的返回 null。p_today 只给测试用
create or replace function public.fin_prune_step(p_today date default (now() at time zone 'Asia/Singapore')::date)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_cut date := (date_trunc('month', p_today) - interval '6 months')::date;  -- 这个月起保留明细
  r record; t0 timestamptz; t1 timestamptz; v_raw int; v_doc int; v_o int; v_tx int; v_tx2 int;
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return null; end if;
  delete from public.fin_month_facts
    where ym <> 'pending' and ym < to_char(date_trunc('month', p_today) - interval '24 months', 'YYYY-MM');

  -- 该月还有订单明细的店：没锁定的，或锁定后又因状态更新重新入库的旧单
  select s.site, s.shop_id, s.tz, to_char(d, 'YYYY-MM') as ym, d::date as d, f.locked_at into r
  from public.fin_shops s
  cross join generate_series(date '2026-08-01', v_cut - interval '1 month', interval '1 month') d
  left join public.fin_month_facts f on f.site = s.site and f.ym = to_char(d, 'YYYY-MM')
  where s.enabled
    and (select count(*) from public.tts_sync_state st where st.shop_id = s.shop_id and st.kind in ('orders','finance') and st.watermark is not null) = 2
    and exists (select 1 from public.tts_orders t where t.shop_id = s.shop_id
      and t.create_time >= d::timestamp at time zone s.tz and t.create_time < (d + interval '1 month')::timestamp at time zone s.tz)
  order by d, s.site limit 1;
  if not found then return null; end if;

  t0 := r.d::timestamp at time zone r.tz;
  t1 := (r.d + interval '1 month')::timestamp at time zone r.tz;
  if r.locked_at is null then
    perform public.fin_refresh_month(r.site, r.ym);
    select count(*) into v_raw from public.tts_orders where shop_id = r.shop_id and create_time >= t0 and create_time < t1;
    select (doc->'orders'->>'orders')::int into v_doc from public.fin_month_facts where site = r.site and ym = r.ym;
    -- 汇总单数少于明细 99% = 汇总不可信，不锁不删
    if coalesce(v_doc, 0) < v_raw * 0.99 then
      raise exception '% % 月汇总只有 % 单，明细 % 单，停止清理', r.site, r.ym, coalesce(v_doc, 0), v_raw;
    end if;
    update public.fin_month_facts set locked_at = now() where site = r.site and ym = r.ym;
  end if;

  with o as (
    delete from public.tts_orders where shop_id = r.shop_id and create_time >= t0 and create_time < t1 returning order_id
  ), x as (
    delete from public.tts_finance_tx f using o where f.shop_id = r.shop_id and f.order_id = o.order_id returning 1
  ) select (select count(*) from o), (select count(*) from x) into v_o, v_tx;
  -- 订单不在库里、只有结算行的（引用仍保留的订单的调整不删）
  delete from public.tts_finance_tx f
    where f.shop_id = r.shop_id and f.order_create_time >= t0 and f.order_create_time < t1
      and not exists (select 1 from public.tts_orders t where t.shop_id = f.shop_id and t.order_id = f.order_id);
  get diagnostics v_tx2 = row_count;
  return format('%s %s 订单 %s 结算 %s', r.site, r.ym, v_o, v_tx + v_tx2);
end $$;

revoke all on function public.fin_refresh_next(int), public.fin_prune_step(date), public.fin_month_facts_keep_locked() from public, anon, authenticated;
grant execute on function public.fin_refresh_next(int), public.fin_prune_step(date) to service_role;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'fin-prune') then perform cron.unschedule('fin-prune'); end if;
  -- 7、8 日 23:50–23:59 UTC = 8、9 日新加坡 07:50–07:59；每分钟 1 个「店铺 × 月份」单独提交，做完即空返回，9 日补漏
  perform cron.schedule('fin-prune', '50-59 23 7,8 * *', $j$set statement_timeout = '8min'; select public.fin_prune_step()$j$);
end $$;

select jobname, schedule, active from cron.job where jobname = 'fin-prune';
-- 停止清理：select cron.unschedule('fin-prune');（已删的明细不能恢复，只能从 TikTok 接口重拉）
