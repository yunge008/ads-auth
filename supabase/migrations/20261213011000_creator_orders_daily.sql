-- 负责人追加要求：达人出单每天一轮，取代 20261213010000 中的整点策略。
-- UTC 22、23、0 点 = 新加坡 06–08 点，跨 UTC 午夜不能重开一轮。
-- 只检查游标，任务完成后不再请求服务端。沿用原请求、密钥读取、日志和独立的历史回补游标。
with job as (
  select jobid, rtrim(split_part(command, '/* dispatch_1213 */', 1), E'; \t\r\n') as base
    from cron.job
   where jobname = 'creator-orders-step'
)
select jobid, cron.alter_job(job_id := jobid, schedule := '*/5 0,22-23 * * *',
  command := base || $daily$
/* dispatch_1213 */
where exists (
  select 1 from public.co_settings
   where id = 1 and (
     (cycle_started_at at time zone 'Asia/Singapore')::date
       is distinct from (now() at time zone 'Asia/Singapore')::date
     or sync_cursor is not null or names_cursor is not null
     or (bf_cursor is not null and bf_from is not null and bf_to is not null
         and extract(minute from now())::int % 30 < 15)
   )
);$daily$)
  from job
 where base ~* '^\s*select\s+public\.cron_log_req\(' and base !~ ';'
   and base like '%net.http_post(%' and base like '%public.get_gmv_cron_secret()%';
