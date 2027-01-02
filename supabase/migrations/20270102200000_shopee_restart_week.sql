-- Shopee 读取重挂 + 先读近 7 天订单（0102.891）。20270102190000 的 shopee-backfill 只在执行当时跑了一步，之后没有续跑（与 12-25 财务历史补拉同一现象，重挂后恢复）。
-- 只加 7 条读取任务、重挂 3 个定时任务、立即跑一步；不删数据。可重复执行，不用 Publish。
create temp table if not exists _shopee_before (jobname text, schedule text, active boolean, last_run text);
truncate _shopee_before;
insert into _shopee_before
select j.jobname, j.schedule, j.active,
  (select d.start_time::text || ' ' || d.status || '：' || left(d.return_message, 200) from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1)
from cron.job j where j.jobname like 'shopee-%';

-- 近 15 天有单的 7 家店：2026-12-26 23:00 ～ 2027-01-02 14:00（新加坡），用来和店小秘导出逐单核对，最先读
insert into public.shopee_jobs (shop_id, kind, t0, t1, prio)
select shop_id, 'ord', '2026-12-26 15:00+00', '2027-01-02 06:00+00', 9 from public.shopee_shops
where shop_id in (1152476473, 1936344785, 1190818000, 1190820451, 1358695313, 1702136770, 1842054197)
on conflict (shop_id, kind, t0, t1) do nothing;

do $$
declare r record;
begin
  for r in select jobname, schedule, command from cron.job where jobname in ('shopee-daily', 'shopee-sync', 'shopee-backfill') loop
    perform cron.unschedule(r.jobname);
    perform cron.schedule(r.jobname, r.schedule, r.command);
    if r.jobname = 'shopee-backfill' then execute r.command; end if;
  end loop;
end $$;

-- 「重挂后」应有 3 行；「近 7 天任务」应为 7
select '重挂前' as step, jobname, schedule, active::text as active, last_run as detail from _shopee_before
union all select '重挂后', jobname, schedule, active::text, null from cron.job where jobname like 'shopee-%'
union all select '近 7 天任务', null, null, null, count(*)::text from public.shopee_jobs where prio = 9
order by 1, 2;
-- 停止：select cron.unschedule(jobname) from cron.job where jobname in ('shopee-sync','shopee-backfill');
