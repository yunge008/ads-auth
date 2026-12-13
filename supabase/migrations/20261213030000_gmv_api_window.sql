-- GMV MAX 接口取数改为「连续主窗口 + 落在早晨已唤醒时段的补跑窗口」（负责人 2026-12-13，降低数据库在线时长）。
-- 背景：原 03:15–05:58 分 6 段（:15–:28、:45–:58 每分钟），段间 17 分钟空档，每段都要重新唤醒数据库；
--       12-10～13 实际每天约 39–45 步做完（03:15 起至 04:24–04:50）。
-- 改后（新加坡时间）：
--   主窗口 gmv-api-daily           03:15–03:59 每分钟（45 次，平日够用）
--   补跑   gmv-api-daily-overflow  06:15–06:29、06:45–06:59、07:15–07:29、07:45–07:59 每分钟（60 次）
--          落在达人出单 06:00–08:55 窗口内（数据库本就醒着，不额外计费），沿用 :15–:29 / :45–:59 错峰槽；
--          平日主窗口做完后这些触发只检查不发请求；每月 5 号加抓上月、或某天慢时由它续完。
--   上月重算 attribution-snapshot-nightly-2（每月 5 号）07:20 → 08:20，确保上月重抓已完成。
-- 两个 gmv-api 任务命令完全相同（含租约 / 已完成判断与 cron_log_req('gmv-api-daily')），同一时刻只会有一个在跑。
-- 回退：
--   select cron.alter_job((select jobid from cron.job where jobname='gmv-api-daily'), schedule := '15-28,45-58 19-21 * * *');
--   select cron.unschedule('gmv-api-daily-overflow');
--   select cron.alter_job((select jobid from cron.job where jobname='attribution-snapshot-nightly-2'), schedule := '20 23 4 * *');
select cron.alter_job(job_id := jobid, schedule := '15-59 19 * * *')
  from cron.job where jobname = 'gmv-api-daily';

select cron.unschedule('gmv-api-daily-overflow')
 where exists (select 1 from cron.job where jobname = 'gmv-api-daily-overflow');
select cron.schedule('gmv-api-daily-overflow', '15-29,45-59 22-23 * * *',
       (select command from cron.job where jobname = 'gmv-api-daily'));

select cron.alter_job(job_id := jobid, schedule := '20 0 5 * *')
  from cron.job where jobname = 'attribution-snapshot-nightly-2';

select jobname, schedule, active from cron.job
 where jobname in ('gmv-api-daily', 'gmv-api-daily-overflow', 'attribution-snapshot-nightly-2') order by jobname;
