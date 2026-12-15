-- 刻字订单客服跟进：恢复定时并改为新加坡 / 北京时间 08:00、12:00、17:00（负责人 2026-12-15）。
-- 1213.608 曾停用（active=false）；本文件同时改时间并启用。UTC = 新加坡 − 8 小时 → 00:00 / 04:00 / 09:00。
-- 估算：08:00 落在早晨已唤醒窗口（额外 0）；12:00、17:00 单独唤醒各约 7.5 分钟 ≈ 0.6 积分/月（docs/API_RATE_LIMITS.md §10）。
-- 回退（再停）：select cron.alter_job(job_id := jobid, active := false) from cron.job where jobname = 'engrave-followup';
select jobname, cron.alter_job(job_id := jobid, schedule := '0 0,4,9 * * *', active := true)
  from cron.job where jobname = 'engrave-followup';
select jobname, schedule, active from cron.job where jobname = 'engrave-followup';
