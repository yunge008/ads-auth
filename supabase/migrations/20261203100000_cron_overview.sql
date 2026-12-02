-- 设置 → 定时任务（1203.470）：列出 pg_cron 全部任务 + 最近一次运行（时间、状态、日志）+ 近 48 小时运行/失败次数。
-- 只读；SECURITY DEFINER（cron 架构普通角色不可读）；只给服务端路由（service role）调用。
create or replace function public.cron_overview()
returns jsonb
language sql
stable
security definer
set search_path = public, cron, pg_catalog
as $$
  select coalesce(jsonb_agg(x order by x->>'jobname'), '[]'::jsonb)
  from (
    select jsonb_build_object(
      'jobid', j.jobid,
      'jobname', j.jobname,
      'schedule', j.schedule,
      'active', j.active,
      'command', left(regexp_replace(j.command, '\s+', ' ', 'g'), 400),
      'last_start', l.start_time,
      'last_end', l.end_time,
      'last_status', l.status,
      'last_message', left(l.return_message, 500),
      'runs_48h', (select count(*) from cron.job_run_details d where d.jobid = j.jobid and d.start_time > now() - interval '48 hours'),
      'fails_48h', (select count(*) from cron.job_run_details d where d.jobid = j.jobid and d.start_time > now() - interval '48 hours' and d.status <> 'succeeded')
    ) as x
    from cron.job j
    left join lateral (
      select d.start_time, d.end_time, d.status, d.return_message
      from cron.job_run_details d
      where d.jobid = j.jobid
      order by d.start_time desc
      limit 1
    ) l on true
  ) t;
$$;
revoke all on function public.cron_overview() from public, anon, authenticated;
grant execute on function public.cron_overview() to service_role;
