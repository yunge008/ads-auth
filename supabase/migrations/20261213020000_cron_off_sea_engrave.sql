-- 停用两个定时任务（负责人 2026-12-13 定，降低 Lovable 数据库在线时长）：
--   sea-inventory-day / -night：海外仓库存预警（页面手动刷新照常可用）
--   engrave-followup：刻字订单客服跟进（停后飞书跟进表不再新增、不再自动关闭）
-- 只设 active=false，不删任务、不改 engrave_followup_settings。
-- 回退：select cron.alter_job((select jobid from cron.job where jobname = '<任务名>'), active := true);
select jobname, cron.alter_job(job_id := jobid, active := false)
  from cron.job
 where jobname in ('sea-inventory-day', 'sea-inventory-night', 'engrave-followup');
select jobname, schedule, active from cron.job
 where jobname in ('sea-inventory-day', 'sea-inventory-night', 'engrave-followup') order by jobname;
