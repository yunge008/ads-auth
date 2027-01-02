-- Shopee 只做启用的店（0102.894）。取代 20270102200000，那份不用再跑（跑过也没关系）。
-- 启用 7 家有单的店：PH 2 家、TH、VN、MY、BR、MX；其余只续授权，不读数据、不进汇总。设置 → Shopee授权 随时可改。
-- 另：不再数单量；先读近 7 天订单（和店小秘核对）；重挂 3 个定时任务并立即跑一步。可重复执行，不会改回页面上关掉的店。
create temp table if not exists _shopee_before (jobname text, schedule text, active boolean, last_run text);
truncate _shopee_before;
insert into _shopee_before
select j.jobname, j.schedule, j.active,
  (select d.start_time::text || ' ' || d.status || '：' || left(d.return_message, 200) from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1)
from cron.job j where j.jobname like 'shopee-%';

-- 只在第一次执行时启用（数单量任务还在 = 第一次）；PH、TH 之前已启用并排好任务
with n as (update public.shopee_shops set sync = true
  where shop_id in (1936344785, 1190820451, 1358695313, 1702136770, 1842054197) and exists (select 1 from public.shopee_jobs where kind = 'cnt')
  returning shop_id)
select shop_id, public.shopee_seed(shop_id, array['ord'], '2026-01-01') + public.shopee_seed(shop_id, array['inc','pay'], '2025-12-28') as 任务数 from n;

delete from public.shopee_jobs where kind = 'cnt';
insert into public.shopee_jobs (shop_id, kind, t0, t1, prio)
select shop_id, 'ord', '2026-12-26 15:00+00', '2027-01-02 06:00+00', 9 from public.shopee_shops where sync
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

-- 「启用店铺」「近 7 天任务」应为 7，「重挂后」应有 3 行
select '重挂前' as step, jobname, schedule, active::text as active, last_run as detail from _shopee_before
union all select '重挂后', jobname, schedule, active::text, null from cron.job where jobname like 'shopee-%'
union all select '启用店铺', null, null, null, count(*)::text from public.shopee_shops where sync
union all select '近 7 天任务', null, null, null, count(*)::text from public.shopee_jobs where prio = 9
order by 1, 2;
-- 回退：update public.shopee_shops set sync = false where shop_id not in (1152476473, 1190818000);
