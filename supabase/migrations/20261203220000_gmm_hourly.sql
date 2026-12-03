-- GMV MAX 监控规则改为每小时一份快照、数据直接读达人出单同步的 co_daily（1203.479，负责人 2026-12-03 定）。
-- 每小时 :47 开一轮，:52 / :57 续跑（原 :17 / :47 两轮）。
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'gmv-max-monitor'), schedule := '47,52,57 * * * *');
select jobname, schedule from cron.job where jobname = 'gmv-max-monitor';
