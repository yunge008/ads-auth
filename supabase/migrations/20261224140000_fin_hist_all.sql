-- 财务面板补历史 2025-01～2026-06（负责人 12-24 选「分批补，对上的锁定后删明细」）。
-- 跑完本文件再点一次 Publish（新路由 fin-hist-check 负责和飞书核对）；tts-export 不用重新部署。可重复跑。
-- 流程（每店从近到远）：拉订单 + 结算单 → 算月汇总 → 与飞书「汇总数据回写」核对 → 对上：汇总锁定进面板、删该月明细；对不上：明细和汇总都留着，不进面板。
-- 例：PH 2026-06 订单总量一致、销售 GMV 与财务 GMV 差 ≤ 阈值 → 锁定、删约 1.7 万单明细；MX-AR 2026-07 财务 GMV 差 3% → 留着等负责人定。
-- 保护：同一家店最多攒 6 个没锁定的月份；数据库超过 6000MB 停止拉取；7 天后没跑完也自动停。只在新加坡 10:00–21:59 跑。

alter table public.fin_hist_facts
  add column if not exists old_gmv numeric,          -- Σ 订单实付（2026-06 之前飞书「销售GMV」的旧口径），本币
  add column if not exists verdict text check (verdict in ('ok', 'empty', 'keep')),
  add column if not exists check_doc jsonb,
  add column if not exists locked_at timestamptz;

insert into public.fin_hist_jobs(site, ym, part)
select s.site, to_char(d, 'YYYY-MM'), p.part from public.fin_shops s
cross join generate_series(date '2025-01-01', date '2026-07-01', interval '1 month') d
cross join (values ('orders'), ('finance')) p(part)
where s.enabled on conflict do nothing;
update public.fin_hist_jobs set tries = 0, fired_at = null where done_at is null;
-- 试拉的两个月重算一次：补上旧口径金额；2025-12 还会用到这次新拉的 2026-04～06 结算单
delete from public.fin_hist_facts where old_gmv is null and locked_at is null;

create or replace function public.fin_hist_tick()
returns text language plpgsql security definer set search_path = '' as $$
declare r record; v_busy text[]; v_msg text := '';
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_hist_tick')) then return 'busy'; end if;

  update public.fin_hist_jobs j set done_at = now()
  from public.fin_shops s, public.tts_sync_state st
  where j.done_at is null and s.site = j.site and st.shop_id = s.shop_id and st.kind = j.part || '@' || j.ym and st.watermark is not null;

  if pg_database_size(current_database()) > 6000::bigint * 1024 * 1024 then return 'paused: db > 6000MB'; end if;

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
        and (st.last_error is null or j.fired_at is null or j.fired_at < now() - interval '5 minutes')
        and (select count(*) from public.fin_hist_jobs o left join public.fin_hist_facts f using (site, ym)
             where o.site = j.site and o.part = 'orders' and o.done_at is not null
               and f.locked_at is null and f.verdict is distinct from 'keep') < 6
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

-- 锁定一个已核对通过的 站点 × 月份：汇总进面板、删该月明细（同一事务，失败整步撤回）
create or replace function public.fin_hist_lock_one(p_site text, p_ym text)
returns text language plpgsql security definer set search_path = '' as $$
declare s public.fin_shops; f public.fin_hist_facts; t0 timestamptz; t1 timestamptz; v_raw int; v_doc int; v_o int; v_tx int; v_tx2 int;
begin
  if p_ym >= '2026-08' then raise exception '% 不是历史月份', p_ym; end if;
  select * into strict s from public.fin_shops where site = p_site;
  select * into strict f from public.fin_hist_facts where site = p_site and ym = p_ym for update;
  if f.locked_at is not null or f.verdict is null or f.verdict not in ('ok', 'empty') or f.doc is null then raise exception '% % 未通过核对', p_site, p_ym; end if;
  t0 := (p_ym || '-01')::timestamp at time zone s.tz;
  t1 := ((p_ym || '-01')::date + interval '1 month')::timestamp at time zone s.tz;
  select count(*) into v_raw from public.tts_orders where shop_id = s.shop_id and create_time >= t0 and create_time < t1;
  v_doc := coalesce((f.doc->'orders'->>'orders')::int, 0);
  if v_doc < v_raw * 0.99 or (f.verdict = 'empty' and v_raw > 0) then
    raise exception '% % 月汇总只有 % 单，明细 % 单', p_site, p_ym, v_doc, v_raw;
  end if;
  if f.verdict = 'ok' then
    insert into public.fin_month_facts(site, ym, doc, refreshed_at, locked_at) values (p_site, p_ym, f.doc, f.refreshed_at, now());
  end if;
  with o as (
    delete from public.tts_orders where shop_id = s.shop_id and create_time >= t0 and create_time < t1 returning order_id
  ), x as (
    delete from public.tts_finance_tx t using o where t.shop_id = s.shop_id and t.order_id = o.order_id returning 1
  ) select (select count(*) from o), (select count(*) from x) into v_o, v_tx;
  -- 引用了别的订单的调整不删：那张订单可能在更早、还没拉的月份
  delete from public.tts_finance_tx t
    where t.shop_id = s.shop_id and t.order_create_time >= t0 and t.order_create_time < t1
      and (public.fin_tx_ref(t.raw) is null or coalesce(t.raw->>'type', 'ORDER') = 'ORDER')
      and not exists (select 1 from public.tts_orders o where o.shop_id = t.shop_id and o.order_id = t.order_id);
  get diagnostics v_tx2 = row_count;
  update public.fin_hist_facts set locked_at = now(), doc = null, error = null where site = p_site and ym = p_ym;
  return format('%s %s 锁定，删订单 %s 结算 %s', p_site, p_ym, v_o, v_tx + v_tx2);
end $$;

-- 每次一步：先锁定核对通过的，再算一个拉完的月份；全部处理完停掉三个任务
create or replace function public.fin_hist_calc()
returns text language plpgsql security definer set search_path = '' as $$
declare r record; s public.fin_shops; v_old numeric; v_msg text;
begin
  if not pg_try_advisory_xact_lock(hashtext('fin_refresh_next')) then return 'busy'; end if;

  select site, ym into r from public.fin_hist_facts
    where verdict in ('ok', 'empty') and locked_at is null and doc is not null and tries < 3 order by ym desc, site limit 1;
  if found then
    begin
      return public.fin_hist_lock_one(r.site, r.ym);
    exception when others then
      update public.fin_hist_facts set tries = tries + 1, error = left(sqlerrm, 300) where site = r.site and ym = r.ym;
      return format('%s %s 锁定失败 %s', r.site, r.ym, sqlerrm);
    end;
  end if;

  -- 订单拉完，且这家店该月及之后各月的结算单都拉完（晚结算、调整都在后面的结算单里）
  select j.site, j.ym into r from public.fin_hist_jobs j left join public.fin_hist_facts f using (site, ym)
    where j.part = 'orders' and j.done_at is not null and f.doc is null and f.locked_at is null and coalesce(f.tries, 0) < 3
      and not exists (select 1 from public.fin_hist_jobs x where x.site = j.site and x.part = 'finance' and x.ym >= j.ym and x.done_at is null)
      and not exists (select 1 from public.fin_month_facts m where m.site = j.site and m.ym = j.ym and m.locked_at is not null)
    order by j.ym desc, j.site limit 1;
  if not found then
    if not exists (select 1 from public.fin_hist_jobs where done_at is null and tries < 150)
       and not exists (select 1 from public.fin_hist_facts where doc is not null and locked_at is null and tries < 3 and verdict is distinct from 'keep') then
      perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc', 'fin-hist-check');
      return 'all done';
    end if;
    return 'wait';
  end if;
  begin
    analyze public.tts_orders (shop_id, order_id, create_time);
    analyze public.tts_finance_tx (shop_id, order_id, order_create_time);
    perform public.fin_refresh_month(r.site, r.ym);
    select * into strict s from public.fin_shops where site = r.site;
    select coalesce(sum((t.raw->'payment'->>'total_amount')::numeric), 0) into v_old from public.tts_orders t
      where t.shop_id = s.shop_id and t.create_time >= (r.ym || '-01')::timestamp at time zone s.tz
        and t.create_time < ((r.ym || '-01')::date + interval '1 month')::timestamp at time zone s.tz;
    insert into public.fin_hist_facts(site, ym, doc, old_gmv, refreshed_at)
      select site, ym, doc, v_old, now() from public.fin_month_facts where site = r.site and ym = r.ym
      on conflict (site, ym) do update set doc = excluded.doc, old_gmv = excluded.old_gmv, refreshed_at = excluded.refreshed_at,
        error = null, tries = 0, verdict = null, check_doc = null;
    delete from public.fin_month_facts where site = r.site and ym = r.ym;
  exception when others then
    insert into public.fin_hist_facts(site, ym, tries, error) values (r.site, r.ym, 1, left(sqlerrm, 300))
      on conflict (site, ym) do update set tries = public.fin_hist_facts.tries + 1, error = excluded.error;
    return format('%s %s 失败 %s', r.site, r.ym, sqlerrm);
  end;
  return format('%s %s ok', r.site, r.ym);
end $$;

-- 有算完没核对的月份才调用路由；过了期限停掉全部任务
create or replace function public.fin_hist_check_tick(p_until timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if now() > p_until then
    perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc', 'fin-hist-check');
    return 'expired';
  end if;
  if not exists (select 1 from public.fin_hist_facts where doc is not null and verdict is null and locked_at is null) then return 'none'; end if;
  perform public.cron_log_req('fin-hist-check', net.http_post(
    url := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/fin-hist-check',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', public.get_gmv_cron_secret()),
    body := '{}'::jsonb, timeout_milliseconds := 120000));
  return 'sent';
end $$;

revoke all on function public.fin_hist_tick(), public.fin_hist_calc(), public.fin_hist_lock_one(text, text), public.fin_hist_check_tick(timestamptz) from public, anon, authenticated;
grant execute on function public.fin_hist_tick(), public.fin_hist_calc(), public.fin_hist_lock_one(text, text), public.fin_hist_check_tick(timestamptz) to service_role;

do $$ begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc', 'fin-hist-check');
  perform cron.schedule('fin-hist-tick', '* 2-13 * * *', 'select public.fin_hist_tick()');
  perform cron.schedule('fin-hist-calc', '* 2-13 * * *', $j$set statement_timeout = '8min'; select public.fin_hist_calc()$j$);
  perform cron.schedule('fin-hist-check', '3-59/5 2-13 * * *', format('select public.fin_hist_check_tick(%L::timestamptz)', now() + interval '7 days'));
end $$;
select public.ai_reader_refresh_grants();
-- 应返回 3 行、active 都是 true
select jobname, schedule, active from cron.job where jobname like 'fin-hist%' order by 1;

-- 停止：select cron.unschedule(jobname) from cron.job where jobname like 'fin-hist%';
-- 让某个对不上的月份也锁定删明细：update public.fin_hist_facts set verdict = 'ok', tries = 0 where site = 'MX-AR' and ym = '2026-07'; select public.fin_hist_lock_one('MX-AR', '2026-07');
-- 从面板撤下历史月份：delete from public.fin_month_facts where ym < '2026-08';（明细已删的只能从 TikTok 重拉）
