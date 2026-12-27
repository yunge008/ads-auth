-- 1227.815：归因快照补跑（新加坡 07:50 = UTC 23:50）
-- 07:00 那次没成功（例：12-27 服务端 1102 中断，快照停在 RUNNING）才重算当月；已成功或正在算就跳过。
-- 只算 07:00 任务的同一个月，不碰历史月。先 Publish 再跑本文件。可重复执行。
DO $$
DECLARE
  c text;
BEGIN
  SELECT command INTO c FROM cron.job WHERE jobname = 'attribution-snapshot-nightly';
  IF c IS NULL THEN RAISE EXCEPTION '找不到定时任务 attribution-snapshot-nightly'; END IF;
  IF c !~ 'body := ''[^'']*''::jsonb' THEN RAISE EXCEPTION '任务命令格式不认识，未改：%', c; END IF;
  c := regexp_replace(c, 'body := ''[^'']*''::jsonb', 'body := ''{"offset":0,"count":1,"only_if_missing":true}''::jsonb');
  c := replace(c, '''attribution-snapshot-nightly''', '''attribution-snapshot-retry''');
  PERFORM cron.schedule('attribution-snapshot-retry', '50 23 * * *', c);
END $$;

SELECT jobname, schedule, active, substring(command from 'body := ''[^'']*''') AS body
FROM cron.job WHERE jobname LIKE 'attribution-snapshot-%' ORDER BY jobname;

-- 回退：SELECT cron.unschedule('attribution-snapshot-retry');
