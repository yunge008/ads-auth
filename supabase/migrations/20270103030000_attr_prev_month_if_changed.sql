-- 0103.907（负责人 2027-01-03 定，变更）：每月 2、5 号 08:20（新加坡）先比对重抓的数据，和上次快照所用的一致就不重算上月。
-- 只改 attribution-snapshot-nightly-2 的参数，时间不变；1 号不用加任务，当天 07:00 的每日快照算的就是上月。
-- 与 Publish 先后不限：Publish 前旧代码不认识新参数，照旧重算。可重复执行；01-03 那次 12 月补算不受影响。
DO $$
DECLARE
  c text;
  j bigint;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'attribution-snapshot-nightly-2';
  IF c IS NULL THEN RAISE EXCEPTION '找不到定时任务 attribution-snapshot-nightly-2'; END IF;
  IF c !~ 'body := ''[^'']*''::jsonb' THEN RAISE EXCEPTION '任务命令格式不认识，未改：%', c; END IF;
  PERFORM cron.alter_job(job_id := j,
    command := regexp_replace(c, 'body := ''[^'']*''::jsonb', 'body := ''{"calendar_offset":1,"only_if_changed":true}''::jsonb'));
END $$;

SELECT jobname, schedule, active, substring(command from 'body := ''[^'']*''') AS body
FROM cron.job WHERE jobname LIKE 'attribution-snapshot-%' ORDER BY jobname;

-- 回退（恢复每次都重算）：把上面 body 改回 {"calendar_offset":1} 再跑一遍
