-- 设置 → 定时任务：log 显示接口实际返回（1203.477，负责人 2026-12-03）。
-- 原来 cron.job_run_details 只有「1 row」（= net.http_post 请求已发出），看不到接口返回。
-- 做法：把定时任务命令 `select net.http_post(...)` 包一层 `select public.cron_log_req('<任务名>', net.http_post(...))`，
-- 记下 request_id；cron_overview 再按 id 关联 pg_net 的响应表 net._http_response（状态码 / 返回内容 / 报错）。
-- 注意：pg_net 响应只保留约 6 小时，更早的只剩「已发出」；以后若有 migration 用 cron.schedule 重建某任务，
-- 该任务会回到未包装状态（log 退回旧显示），重跑本文件末尾的 do 块即可。

create table if not exists public.cron_req_log (
  id bigserial primary key,
  jobname text not null,
  request_id bigint,
  created_at timestamptz not null default now()
);
create index if not exists cron_req_log_job_time on public.cron_req_log (jobname, created_at desc);
alter table public.cron_req_log enable row level security;

create or replace function public.cron_log_req(_job text, _req bigint)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.cron_req_log (jobname, request_id) values (_job, _req);
  -- 只留 7 天（约 1% 的调用顺带清一次）
  if random() < 0.01 then
    delete from public.cron_req_log where created_at < now() - interval '7 days';
  end if;
  return _req;
end;
$$;
revoke all on function public.cron_log_req(text, bigint) from public, anon, authenticated;
-- 只授给跑定时任务的角色（cron.job.username）
do $$
declare u text;
begin
  for u in select distinct username from cron.job loop
    execute format('grant execute on function public.cron_log_req(text, bigint) to %I', u);
  end loop;
end $$;

-- 包装现有任务：只处理「单条 select net.http_post(...)」的命令，其余（多语句、已包装、带别名）不动
do $$
declare
  r record;
  expr text;
begin
  for r in select jobid, jobname, command from cron.job loop
    if r.command ~* '^\s*select\s+net\.http_post\('
       and r.command !~* 'cron_log_req'
       and (length(r.command) - length(replace(r.command, ';', ''))) <= 1
       and r.command !~* '\)\s+as\s+\w+\s*;?\s*$' then
      expr := regexp_replace(regexp_replace(r.command, '^\s*select\s+', '', 'i'), ';\s*$', '');
      perform cron.alter_job(job_id := r.jobid, command := format('select public.cron_log_req(%L, %s);', r.jobname, expr));
    end if;
  end loop;
end $$;

-- 定时任务总览：加最近一次接口返回 + 近 48 小时接口失败次数（仅 pg_net 仍保留的响应）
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
      'logged', j.command ~* 'cron_log_req',
      'last_start', l.start_time,
      'last_end', l.end_time,
      'last_status', l.status,
      'last_message', left(l.return_message, 500),
      'runs_48h', (select count(*) from cron.job_run_details d where d.jobid = j.jobid and d.start_time > now() - interval '48 hours'),
      'fails_48h', (select count(*) from cron.job_run_details d where d.jobid = j.jobid and d.start_time > now() - interval '48 hours' and d.status <> 'succeeded'),
      'http', (
        select jsonb_build_object(
          'at', q.created_at,
          'status', h.status_code,
          'timed_out', h.timed_out,
          'error', h.error_msg,
          'content', left(h.content, 800),
          'expired', h.id is null
        )
        from public.cron_req_log q
        left join net._http_response h on h.id = q.request_id
        where q.jobname = j.jobname
        order by q.created_at desc
        limit 1
      ),
      'http_fails_48h', (
        select count(*)
        from public.cron_req_log q
        join net._http_response h on h.id = q.request_id
        where q.jobname = j.jobname and q.created_at > now() - interval '48 hours'
          and (h.status_code >= 400 or h.timed_out or h.error_msg is not null or h.content ~ '"ok"\s*:\s*false')
      )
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
