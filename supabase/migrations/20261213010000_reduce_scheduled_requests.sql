-- 新加坡 08:00–21:00 共 14 轮。pg_cron 为 UTC。保留 jobid、请求体、密钥读取和 cron_log_req。
-- 仅调整已有任务，不新建任务。重跑时替换本文件追加的条件，避免重复拼接。
-- 回退：去掉 /* dispatch_1213 */ 标记及之后的条件，恢复达人 */5 * * * *、
-- 建联 3-59/10 * * * *，监控 active=true。GMV 每日抓取的时间窗口不变。
with jobs as (
  select jobid, jobname, schedule, active,
         rtrim(split_part(command, '/* dispatch_1213 */', 1), E'; \t\r\n') as base
    from cron.job
   where jobname in ('gmv-max-monitor', 'creator-orders-step', 'xinpin-u-10min', 'gmv-api-daily')
), changes as (
  select jobid, jobname,
         case jobname
           when 'creator-orders-step' then '*/5 0-13 * * *'
           when 'xinpin-u-10min' then '0 0-13 * * *'
           else schedule
         end as new_schedule,
         case when jobname = 'gmv-max-monitor' then false else active end as new_active,
         case jobname
           when 'creator-orders-step' then base || $creator$
/* dispatch_1213 */
where exists (
  select 1 from public.co_settings
   where id = 1 and (
     cycle_started_at is null or cycle_started_at < date_trunc('hour', now())
     or sync_cursor is not null
     or (names_cursor is not null and extract(minute from now()) >= 45)
     or (bf_cursor is not null and bf_from is not null and bf_to is not null
         and extract(minute from now())::int % 30 < 15)
   )
);$creator$
           when 'gmv-api-daily' then base || $daily$
/* dispatch_1213 */
where exists (
  select 1 from public.gmv_api_daily_state
   where id = 1 and (lease_until is null or lease_until < now())
     and (notified_date is distinct from (now() at time zone 'Asia/Singapore')::date
          or exists (
            select 1 from public.gmv_api_daily
             where run_date = (now() at time zone 'Asia/Singapore')::date
               and phase not in ('done','failed')
          ))
);$daily$
         end as new_command
    from jobs
)
-- 单条语句整体生效。若请求已被其他迁移改成多语句或不再是带日志的 POST，则不改任何任务。
select jobname, cron.alter_job(job_id := jobid, schedule := new_schedule,
                               command := new_command, active := new_active)
  from changes
 where (select count(*) = 4 and bool_and(
          base ~* '^\s*select\s+public\.cron_log_req\(' and base !~ ';'
          and base like '%net.http_post(%' and base like '%public.get_gmv_cron_secret()%'
        ) from jobs);
