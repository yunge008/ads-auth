-- 设置 → 定时任务：接口返回过 6 小时就看不到（1209.595，负责人 2026-12-09「基本都没有运行时间」）。
-- 原因：pg_net 响应表 net._http_response 只留 6 小时（pg_net.ttl = 6 hours，实测），
--       每天只跑 1–4 次的任务打开页面时多半已被清掉 → 只剩「已发出」、用时 —。
-- 做法：cron_req_log 加几列，把响应抄一份（只抄前 800 字）；抄写挂在 cron_log_req 里——
--       每次任何定时任务发请求时顺带补抄 6 小时内还没抄的响应（达人出单每 5 分钟一次，最多晚 5 分钟抄到）。
--       不新增定时任务、不改 pg_net 设置。cron_req_log 仍只留 7 天。
-- 回退：重跑 20261203200000_cron_req_log.sql 里的两个 create or replace function（新列留着无害）。

alter table public.cron_req_log
  add column if not exists resp_at timestamptz,
  add column if not exists resp_status int,
  add column if not exists resp_timed_out boolean,
  add column if not exists resp_error text,
  add column if not exists resp_content text;

create or replace function public.cron_log_req(_job text, _req bigint)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.cron_req_log (jobname, request_id) values (_job, _req);
  -- 补抄已返回、还没抄的响应（pg_net 只留 6 小时）
  update public.cron_req_log q
     set resp_at = h.created, resp_status = h.status_code, resp_timed_out = h.timed_out,
         resp_error = h.error_msg, resp_content = left(h.content, 800)
    from net._http_response h
   where h.id = q.request_id
     and q.resp_at is null
     and q.created_at > now() - interval '7 hours';
  -- 只留 7 天（约 1% 的调用顺带清一次）
  if random() < 0.01 then
    delete from public.cron_req_log where created_at < now() - interval '7 days';
  end if;
  return _req;
end;
$$;

-- 定时任务总览：pg_net 还在就读 pg_net，否则读抄下来的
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
          'status', coalesce(h.status_code, q.resp_status),
          'timed_out', coalesce(h.timed_out, q.resp_timed_out),
          'error', coalesce(h.error_msg, q.resp_error),
          'content', coalesce(left(h.content, 800), q.resp_content),
          'expired', h.id is null and q.resp_at is null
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
        left join net._http_response h on h.id = q.request_id
        where q.jobname = j.jobname and q.created_at > now() - interval '48 hours'
          and (h.id is not null or q.resp_at is not null)
          and (coalesce(h.status_code, q.resp_status) >= 400
               or coalesce(h.timed_out, q.resp_timed_out)
               or coalesce(h.error_msg, q.resp_error) is not null
               or coalesce(h.content, q.resp_content) ~ '"ok"\s*:\s*false')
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

-- 核对：跑完约 5 分钟后应有 resp_at 非空的行
-- select jobname, count(*) filter (where resp_at is not null) captured, count(*) total
-- from public.cron_req_log where created_at > now() - interval '7 hours' group by 1 order by 1;
