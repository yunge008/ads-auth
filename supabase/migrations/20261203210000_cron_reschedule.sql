-- 定时任务调整（1203.478，负责人 2026-12-03；时间按新加坡，cron 写 UTC）：
-- ① 订单 / 财务入库 每天 3 轮 → 1 轮：新加坡 06:40 开始、06:52 续跑（业务只需每天更新一次）
-- ② SEA 库存只留早上 09:10（发飞书），停掉 21:10 那次
-- ③ 归因每晚快照 02:00 → 06:00：放到 gmv-api-daily（03:15–05:58 取前一天接口数据）之后，切到接口来源后当晚数据才进快照
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'tts-daily-sync'), schedule := '40,52 22 * * *');
select cron.unschedule('sea-inventory-night') where exists (select 1 from cron.job where jobname = 'sea-inventory-night');
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'attribution-snapshot-nightly'), schedule := '0 22 * * *');
select jobname, schedule from cron.job where jobname in ('tts-daily-sync', 'sea-inventory-day', 'sea-inventory-night', 'attribution-snapshot-nightly') order by jobname;
