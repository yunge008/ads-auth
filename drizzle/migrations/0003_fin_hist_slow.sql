-- lovable-cron-fallback-reviewed: temporary bounded backfill (22 of 418 jobs left) that already runs every minute; this lowers it to every 2 minutes in a 4-hour window, owner-authored
-- 营收利润表历史补拉改慢速（12-26：每分钟一轮、连跑 4 小时后数据库从新加坡约 14:15 到 21:42 基本无响应）。
-- 原：每天 10:00–21:59，每分钟一轮。改：每天 10:00–13:59，每 2 分钟一轮；数据库里有语句跑了超过 60 秒就跳过这一轮。
-- 不改函数、不删数据，从断点接着跑；已停掉或没停掉都跑这一份。可重复跑。
do $$
declare v_guard text := $g$ where not exists (select 1 from pg_catalog.pg_stat_activity
  where state = 'active' and backend_type in ('client backend', 'pg_cron') and pid <> pg_backend_pid() and query_start < now() - interval '60 seconds')$g$;
begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc', 'fin-hist-check');
  perform cron.schedule('fin-hist-tick', '*/2 2-5 * * *', 'select public.fin_hist_tick()' || v_guard);
  perform cron.schedule('fin-hist-calc', '1-59/2 2-5 * * *', $j$set statement_timeout = '4min'; select public.fin_hist_calc()$j$ || v_guard);
  perform cron.schedule('fin-hist-check', '4-59/10 2-5 * * *', format('select public.fin_hist_check_tick(%L::timestamptz)', now() + interval '7 days') || v_guard);
end $$;
-- 应返回 3 行，schedule 都是 2-5
select jobname, schedule, active from cron.job where jobname like 'fin-hist%' order by 1;
-- 停止：select cron.unschedule(jobname) from cron.job where jobname like 'fin-hist%';