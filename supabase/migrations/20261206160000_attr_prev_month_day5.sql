-- 1206.588（负责人 2026-12-06 定，变更）：每月 5 号重抓上月接口数据（gmv-api-daily，新加坡 03:15–05:58）后，
-- 新加坡 5 号 07:20（= UTC 4 号 23:20）重算上月归因快照一次；其他日子不回溯历史月。
-- job 名 attribution-snapshot-nightly-2（1206.587 停用的 job 25）改用 calendar_offset=1：按日历选上月，
-- 不再用 offset=1（「最近有就绪上传的第二个月」，月初新月份还没有批次时会选到上上月）。需 Publish 后生效。
DO $$
DECLARE
  c text;
  j bigint;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'attribution-snapshot-nightly-2';
  IF c IS NULL THEN RAISE EXCEPTION '找不到定时任务 attribution-snapshot-nightly-2'; END IF;
  IF c !~ 'body := ''[^'']*''::jsonb' THEN RAISE EXCEPTION '任务命令格式不认识，未改：%', c; END IF;
  PERFORM cron.alter_job(job_id := j, schedule := '20 23 4 * *', active := true,
    command := regexp_replace(c, 'body := ''[^'']*''::jsonb', 'body := ''{"calendar_offset":1}''::jsonb'));
END $$;

SELECT jobid, jobname, schedule, active, substring(command from 'body := ''[^'']*''') AS body
FROM cron.job WHERE jobname LIKE 'attribution-snapshot-nightly%' ORDER BY jobname;

-- 回退：SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname='attribution-snapshot-nightly-2'), active := false);
