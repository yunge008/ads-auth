-- 0103.906（负责人 2027-01-03 定，变更）：上月数据改为每月 2 号重抓 + 重算，5 号那次保留作复核（原只在 5 号）。
-- 原因：1 号不抓上月，上月最后一天要等到 5 号才有。例：2026-12 快照用 12-31 03:15 抓的数据，缺 12-31 当天 GMV 9,396.65（1.85%）。
-- 重抓由网页端代码控制（src/lib/gmv-api-daily.server.ts，需 Publish，2027-02-02 起用到）；本文件不依赖 Publish，现在就能跑。
-- 可重复执行。

-- 1) 上月归因重算：新加坡每月 2、5 号 08:20（= UTC 00:20，排在重抓补跑窗口 07:59 之后）
-- 2) 2026-12 提前补算一次：03:10 前执行 → 当天，之后执行 → 次日；03:15 重抓、08:20 重算，跑完自动删除。
DO $$
DECLARE
  c text;
  j bigint;
  sg timestamp := now() AT TIME ZONE 'Asia/Singapore';
  d date := CASE WHEN sg::time < time '03:10' THEN sg::date ELSE sg::date + 1 END;
BEGIN
  SELECT jobid, command INTO j, c FROM cron.job WHERE jobname = 'attribution-snapshot-nightly-2';
  IF c IS NULL THEN RAISE EXCEPTION '找不到定时任务 attribution-snapshot-nightly-2'; END IF;
  IF c !~ 'body := ''\{"calendar_offset":1\}''::jsonb' THEN RAISE EXCEPTION '任务命令格式不认识，未改：%', c; END IF;
  PERFORM cron.alter_job(job_id := j, schedule := '20 0 2,5 * *', active := true);

  IF d < date '2027-01-05' THEN -- 01-05 起由常规任务处理
    INSERT INTO public.gmv_api_daily (run_date, country, month)
    SELECT DISTINCT d, country, '2026-12' FROM public.advertiser_countries WHERE active
    ON CONFLICT DO NOTHING;
    PERFORM cron.schedule('attribution-snapshot-once-202612', format('20 0 %s 1 *', extract(day FROM d)::int),
      rtrim(c, E'; \t\r\n') || '; select cron.unschedule(''attribution-snapshot-once-202612'');');
  END IF;
END $$;

SELECT jobname, schedule, active FROM cron.job WHERE jobname IN ('attribution-snapshot-nightly-2', 'attribution-snapshot-once-202612') ORDER BY jobname;

-- 回退：
--   select cron.alter_job((select jobid from cron.job where jobname = 'attribution-snapshot-nightly-2'), schedule := '20 0 5 * *');
--   select cron.unschedule('attribution-snapshot-once-202612');  -- 只在还没跑时需要
