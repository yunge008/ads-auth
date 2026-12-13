-- 1213.612 定时任务集中第 1 步（负责人 2026-12-13 批准，方案文档「执行计划 v3」）。pg_cron 为 UTC，注释为新加坡时间。
-- 令牌刷新 05:17 → 03:10（排在 GMV 03:15 前）；自动授权 19:00 → 08:30；余额卡片 10:00 → 08:50（后两项负责人同意改业务时间）。
-- 回退：tts-token-refresh '17 21 * * *'、authorize-daily-1900-bjt '0 11 * * *'、balance-alert-daily '0 2 * * *'。
select cron.alter_job(job_id := jobid, schedule := '10 19 * * *') from cron.job where jobname = 'tts-token-refresh';
select cron.alter_job(job_id := jobid, schedule := '30 0 * * *') from cron.job where jobname = 'authorize-daily-1900-bjt';
select cron.alter_job(job_id := jobid, schedule := '50 0 * * *') from cron.job where jobname = 'balance-alert-daily';
select jobname, schedule, active from cron.job where jobname in ('tts-token-refresh','authorize-daily-1900-bjt','balance-alert-daily') order by jobname;
