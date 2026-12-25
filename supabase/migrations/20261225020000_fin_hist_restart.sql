-- 重挂财务历史补齐的三个定时任务（12-25：20261224140000 的函数和 418 项任务都在库，但 10:00 后三个任务一次没执行，原因看本文件最后的返回）。
-- 只重挂任务并立即跑一步，不改函数、不删数据；可重复跑。
create temp table if not exists _fin_hist_before (jobname text, schedule text, active boolean, username text, last_run text);
truncate _fin_hist_before;
insert into _fin_hist_before
select j.jobname, j.schedule, j.active, j.username,
  (select d.start_time::text || ' ' || d.status || '：' || left(d.return_message, 200) from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1)
from cron.job j where j.jobname like 'fin-hist%';

do $$ begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc', 'fin-hist-check');
  perform cron.schedule('fin-hist-tick', '* 2-13 * * *', 'select public.fin_hist_tick()');
  perform cron.schedule('fin-hist-calc', '* 2-13 * * *', $j$set statement_timeout = '8min'; select public.fin_hist_calc()$j$);
  perform cron.schedule('fin-hist-check', '3-59/5 2-13 * * *', format('select public.fin_hist_check_tick(%L::timestamptz)', now() + interval '7 days'));
end $$;

-- 「重挂前」= 原来的任务状态（没有这几行 = 原来就没挂上）；「重挂后」应有 3 行；「立即跑一步」应列出最多 4 项「站点 月份 类型」
select '重挂前' as step, jobname, schedule, active::text as active, username, last_run as detail from _fin_hist_before
union all
select '重挂后', jobname, schedule, active::text, username, null from cron.job where jobname like 'fin-hist%'
union all
select '立即跑一步', null, null, null, null, public.fin_hist_tick()
order by 1, 2;

-- 停止：select cron.unschedule(jobname) from cron.job where jobname like 'fin-hist%';
