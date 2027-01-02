-- 飞书每日一条日报（负责人 2027-01-02：新加坡 08:00 发）。先 Publish 再跑本文件；反过来也不丢消息，只是 08:00 那次要等 Publish 后才有。
-- ① daily_notices：各任务的提醒先记在这里 ② daily_digests：每天发没发 ③ 定时 daily-digest 08:00，08:04 / 08:10 只在没发成功时补发
-- ④ 四个原来 08:00 后的任务前移，当天结果进当天日报：素材授权 08:30→07:32、余额 08:50→07:38、需要授权素材 08:13→07:52、申样到期 08:40→07:56
-- 全部落在 06:00–09:00 已唤醒窗口，不增加数据库活跃时长。
-- 回退：select cron.unschedule('daily-digest'); drop table public.daily_notices;（各任务随即恢复当场发）
--   并把时间改回：authorize-daily-1900-bjt '30 0 * * *'、balance-alert-daily '50 0 * * *'、ad-auth-sheet '13 0 * * *'、sample-digest '40 0 * * *'。

create table if not exists public.daily_notices (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  job text not null,
  level text not null check (level in ('fail', 'warn', 'ok')),
  title text not null,
  lines jsonb not null default '[]'::jsonb,
  links jsonb not null default '[]'::jsonb,
  detail jsonb
);
alter table public.daily_notices add column if not exists detail jsonb;
create index if not exists daily_notices_created_idx on public.daily_notices (created_at);

create table if not exists public.daily_digests (
  d date primary key,
  claimed_at timestamptz,
  sent_at timestamptz,
  window_end timestamptz,
  items jsonb
);

do $$
declare t text;
begin
  foreach t in array array['daily_notices', 'daily_digests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- 网页接口类定时任务的运行记录（pg_net 响应还没抄进 cron_req_log 的直接读 pg_net）
create or replace function public.daily_digest_runs(_since timestamptz)
returns table (job text, at timestamptz, status int, timed_out boolean, error text, content text)
language sql stable security definer set search_path = public, pg_catalog
as $$
  select q.jobname, q.created_at, coalesce(h.status_code, q.resp_status), coalesce(h.timed_out, q.resp_timed_out),
         coalesce(h.error_msg, q.resp_error), coalesce(left(h.content, 800), q.resp_content)
  from public.cron_req_log q
  left join net._http_response h on h.id = q.request_id and q.resp_at is null
  where q.created_at > _since
  order by q.created_at desc
  limit 900
$$;

-- 直接执行 SQL 的定时任务：最后一次失败的
create or replace function public.daily_digest_sql_fails(_since timestamptz)
returns table (jobname text, last_start timestamptz, message text)
language sql stable security definer set search_path = public, pg_catalog
as $$
  select j.jobname::text, d.start_time, left(d.return_message, 300)
  from cron.job j
  cross join lateral (
    select r.start_time, r.status, r.return_message from cron.job_run_details r
    where r.jobid = j.jobid and r.start_time > _since and r.status in ('succeeded', 'failed')
    order by r.start_time desc limit 1
  ) d
  where j.active and d.status = 'failed'
$$;

revoke all on function public.daily_digest_runs(timestamptz) from public, anon, authenticated;
revoke all on function public.daily_digest_sql_fails(timestamptz) from public, anon, authenticated;
grant execute on function public.daily_digest_runs(timestamptz) to service_role;
grant execute on function public.daily_digest_sql_fails(timestamptz) to service_role;

select cron.alter_job(job_id := jobid, schedule := '32 23 * * *') from cron.job where jobname = 'authorize-daily-1900-bjt';
select cron.alter_job(job_id := jobid, schedule := '38 23 * * *') from cron.job where jobname = 'balance-alert-daily';
select cron.alter_job(job_id := jobid, schedule := '52 23 * * *') from cron.job where jobname = 'ad-auth-sheet';
select cron.alter_job(job_id := jobid, schedule := '56 23 * * *') from cron.job where jobname = 'sample-digest';

do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/daily-digest-cron';
begin
  if exists (select 1 from cron.job where jobname = 'daily-digest') then
    perform cron.unschedule('daily-digest');
  end if;
  perform cron.schedule('daily-digest', '0,4,10 0 * * *',
    format('select public.cron_log_req(''daily-digest'', net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 60000));', url));
end $$;

select public.ai_reader_refresh_grants();
notify pgrst, 'reload schema';
select jobname, schedule, active from cron.job
where jobname in ('daily-digest', 'authorize-daily-1900-bjt', 'balance-alert-daily', 'ad-auth-sheet', 'sample-digest') order by jobname;
