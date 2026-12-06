-- 1206.580：归因快照每个定时任务只跑一个月（新加坡 07:00 / 07:20 / 07:40 = UTC 23:00 / 23:20 / 23:40）
-- 原来一个请求串行跑最近 3 个月，超过 pg_net 600 秒后连接断开，第 3 个月判到一半被回收（12-06 10 月快照失败）。
-- 可重复执行：按现有任务的 command 改写 body，新任务同名 schedule 会覆盖。
DO $$
DECLARE
  c text;
  j bigint;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'attribution-snapshot-nightly';
  IF c IS NULL THEN RAISE EXCEPTION '找不到定时任务 attribution-snapshot-nightly'; END IF;
  IF c !~ 'body := ''[^'']*''::jsonb' THEN RAISE EXCEPTION '任务命令格式不认识，未改：%', c; END IF;
  PERFORM cron.alter_job(job_id := j, schedule := '0 23 * * *',
    command := regexp_replace(c, 'body := ''[^'']*''::jsonb', 'body := ''{"offset":0,"count":1}''::jsonb'));
  PERFORM cron.schedule('attribution-snapshot-nightly-2', '20 23 * * *',
    regexp_replace(c, 'body := ''[^'']*''::jsonb', 'body := ''{"offset":1,"count":1}''::jsonb'));
  PERFORM cron.schedule('attribution-snapshot-nightly-3', '40 23 * * *',
    regexp_replace(c, 'body := ''[^'']*''::jsonb', 'body := ''{"offset":2,"count":1}''::jsonb'));
END $$;

SELECT jobname, schedule, substring(command from 'body := ''[^'']*''') AS body
FROM cron.job WHERE jobname LIKE 'attribution-snapshot-nightly%' ORDER BY jobname;
