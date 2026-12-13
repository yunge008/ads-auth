-- 停用 SEA 海外仓库存预警定时任务（负责人 2026-12-13 定，降低 Lovable 数据库在线时长）。
-- 只停定时，不删任务、不改页面；页面手动刷新照常可用。
-- 回退：select cron.alter_job((select jobid from cron.job where jobname = 'sea-inventory-day'), active := true);
select jobname, cron.alter_job(job_id := jobid, active := false)
  from cron.job
 where jobname in ('sea-inventory-day', 'sea-inventory-night');
select jobname, schedule, active from cron.job where jobname like 'sea-inventory%';
