-- 1224.761 财务面板历史月汇总试跑（负责人 12-24 选「先试 2 个月，对上再补全部」）：2026-07、2025-12 × 9 站。
-- 必须先让 Lovable 部署 tts-export（1224.761 起认 month 参数），再跑本文件；不用 Publish。
-- 每分钟一轮：最多 4 个 tts-export 调用同时拉（订单按下单月；结算单取下单月起 4 个月，2026-08 起的库里已有），
--   报错的隔 5 分钟再试，单项最多 150 轮；某站某月两部分都拉完 → 算月汇总，结果放 fin_hist_facts，不进面板、不影响现有月份；全部算完自动停。
-- 只在新加坡 10:00–21:59 跑，避开夜间和早晨的定时任务。明细不删，等负责人看过差异表再处理。

create table if not exists public.fin_hist_jobs (
  site text not null, ym text not null, part text not null check (part in ('orders','finance')),
  fired_at timestamptz, tries int not null default 0, done_at timestamptz,
  primary key (site, ym, part)
);
create table if not exists public.fin_hist_facts (
  site text not null, ym text not null, doc jsonb, refreshed_at timestamptz, tries int not null default 0, error text,
  primary key (site, ym)
);
alter table public.fin_hist_jobs enable row level security;
alter table public.fin_hist_facts enable row level security;
revoke all on public.fin_hist_jobs, public.fin_hist_facts from anon, authenticated;
grant all on public.fin_hist_jobs, public.fin_hist_facts to service_role;

insert into public.fin_hist_jobs(site, ym, part)
select s.site, m.ym, p.part from public.fin_shops s
cross join (values ('2026-07'), ('2025-12')) m(ym) cross join (values ('orders'), ('finance')) p(part)
where s.enabled on conflict do nothing;

-- 与现有版本唯一差别：只看 2026-08 起的结算单，历史结算单里别的月份的调整不算进「调整未归月」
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
      and f.statement_time >= '2026-07-31 00:00+00'  -- 每日入库的第一张结算单（SYNC_FROM 前 1 天）
      and (public.fin_tx_ref(f.raw) is not null or f.order_create_time is null)
      and not exists (select 1 from public.tts_orders t where t.shop_id = s.shop_id and t.order_id = public.fin_tx_ref(f.raw))
  ) x;
  insert into public.fin_month_facts(site, ym, doc, refreshed_at) values (p_site, 'pending', v_doc, now())
  on conflict (site, ym) do update set doc = excluded.doc, refreshed_at = excluded.refreshed_at;
end $$;

create or replace function public.fin_hist_tick()
returns text language plpgsql security definer set search_path = '' as $$
declare r record; v_busy text[]; v_msg text := '';
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_hist_tick')) then return 'busy'; end if;

  update public.fin_hist_jobs j set done_at = now()
  from public.fin_shops s, public.tts_sync_state st
  where j.done_at is null and s.site = j.site and st.shop_id = s.shop_id and st.kind = j.part || '@' || j.ym and st.watermark is not null;

  -- 试了 3 次连进度都没写出来（例如 tts-export 还没部署新版）→ 不再重试
  update public.fin_hist_jobs j set tries = 150
  from public.fin_shops s
  where j.done_at is null and j.tries between 3 and 149 and j.fired_at < now() - interval '150 seconds' and s.site = j.site
    and not exists (select 1 from public.tts_sync_state st where st.shop_id = s.shop_id and st.kind = j.part || '@' || j.ym);

  -- 一次调用约 45–60 秒，结束时更新 last_run_at；150 秒没更新 = 中途断了，从断点续拉
  select coalesce(array_agg(j.site || '|' || j.part), '{}') into v_busy
    from public.fin_hist_jobs j join public.fin_shops s using (site)
    left join public.tts_sync_state st on st.shop_id = s.shop_id and st.kind = j.part || '@' || j.ym
    where j.done_at is null and j.fired_at > now() - interval '150 seconds' and (st.last_run_at is null or st.last_run_at < j.fired_at);
  for r in
    select * from (
      select distinct on (j.site, j.part) j.site, j.ym, j.part, s.shop_id
      from public.fin_hist_jobs j join public.fin_shops s using (site)
      left join public.tts_sync_state st on st.shop_id = s.shop_id and st.kind = j.part || '@' || j.ym
      where j.done_at is null and j.tries < 150 and j.site || '|' || j.part <> all (v_busy)
        and (st.last_error is null or j.fired_at < now() - interval '5 minutes')  -- 上次报错的隔 5 分钟再试
      order by j.site, j.part, j.ym desc
    ) x order by array_position(array['PH','TH','VN','MX-AR'], x.site) nulls last, x.site, x.part
    limit greatest(0, 4 - cardinality(v_busy))
  loop
    perform net.http_post(
      url := 'https://ifwyjsdvptbfuqhonnzd.supabase.co/functions/v1/tts-export',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', public.get_gmv_cron_secret()),
      body := jsonb_build_object('kind', 'sync', 'part', r.part, 'shop_id', r.shop_id, 'month', r.ym),
      timeout_milliseconds := 150000);
    update public.fin_hist_jobs set fired_at = now(), tries = tries + 1 where site = r.site and ym = r.ym and part = r.part;
    v_msg := v_msg || format('%s %s %s; ', r.site, r.ym, r.part);
  end loop;
  return coalesce(nullif(v_msg, ''), 'wait');
end $$;

-- 算一个拉完的 站点 × 月份；全部算完时停掉两个任务
create or replace function public.fin_hist_calc()
returns text language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return 'busy'; end if;
  select j.site, j.ym into r from public.fin_hist_jobs j left join public.fin_hist_facts f using (site, ym)
    where f.doc is null and coalesce(f.tries, 0) < 3
    group by j.site, j.ym having bool_and(j.done_at is not null) order by j.ym desc, j.site limit 1;
  if not found then
    if not exists (select 1 from public.fin_hist_jobs where done_at is null and tries < 150) then
      perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc');
      return 'all done';
    end if;
    return 'wait';
  end if;
  begin
    analyze public.tts_orders (shop_id, order_id, create_time);
    analyze public.tts_finance_tx (shop_id, order_id, order_create_time);
    perform public.fin_refresh_month(r.site, r.ym);
    -- 移出面板用的表：核对通过前不显示
    insert into public.fin_hist_facts(site, ym, doc, refreshed_at)
      select site, ym, doc, now() from public.fin_month_facts where site = r.site and ym = r.ym
      on conflict (site, ym) do update set doc = excluded.doc, refreshed_at = excluded.refreshed_at, error = null;
    delete from public.fin_month_facts where site = r.site and ym = r.ym;
  exception when others then
    insert into public.fin_hist_facts(site, ym, tries, error) values (r.site, r.ym, 1, left(sqlerrm, 300))
      on conflict (site, ym) do update set tries = public.fin_hist_facts.tries + 1, error = excluded.error;
    return format('%s %s 失败 %s', r.site, r.ym, sqlerrm);
  end;
  return format('%s %s ok', r.site, r.ym);
end $$;

revoke all on function public.fin_refresh_pending(text), public.fin_hist_tick(), public.fin_hist_calc() from public, anon, authenticated;
grant execute on function public.fin_refresh_pending(text), public.fin_hist_tick(), public.fin_hist_calc() to service_role;

do $$ begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc');
  perform cron.schedule('fin-hist-tick', '* 2-13 * * *', 'select public.fin_hist_tick()');
  perform cron.schedule('fin-hist-calc', '* 2-13 * * *', $j$set statement_timeout = '8min'; select public.fin_hist_calc()$j$);
end $$;
select public.ai_reader_refresh_grants();
select jobname, schedule, active from cron.job where jobname like 'fin-hist%';
-- 重试：update public.fin_hist_jobs set tries = 0, fired_at = null where done_at is null; 再重跑本文件
-- 停止：select cron.unschedule('fin-hist-tick'); select cron.unschedule('fin-hist-calc');
