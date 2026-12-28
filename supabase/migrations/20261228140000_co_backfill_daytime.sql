-- 1228.841 GMV Max 日报广告组补抓：白天连续跑（负责人 12-28 要求趁数据库升到 Mini 补完）
-- 新加坡 09:00–21:59 每分钟检查一次，同一时刻只跑一步。自动避让：
--   · 「商品表现」首次补数（prod-day-init）没跑完 → 不启动；它跑完自动消失后才开始
--   · 数据库有超过 10 秒的查询在跑 → 跳过这一分钟
--   · 12:00–12:24、17:00–17:24 达人出单刷当天 → 跳过
-- 补完、或 2026-12-31 后，自动删除本任务。需先 Publish（没 Publish 时只会返回「不在同步时段」，不影响数据）。
-- 请求等待 300 秒（原早晨任务 60 秒，PH 单日约 3–4 分钟）。
do $$ begin
  if exists (select 1 from cron.job where jobname = 'creator-orders-backfill') then perform cron.unschedule('creator-orders-backfill'); end if;
  perform cron.schedule('creator-orders-backfill', '* 1-13 * * *', $c$
select case
  when now() > '2026-12-31 22:00+08' or exists (select 1 from public.co_settings where id = 1 and bf_cursor is null)
    then cron.unschedule('creator-orders-backfill')::text
  when exists (select 1 from cron.job where jobname = 'prod-day-init') then 'wait prod-day-init'
  when extract(hour from now() at time zone 'Asia/Singapore') in (12, 17) and extract(minute from now()) < 25 then 'wait daily'
  when exists (select 1 from public.co_settings where id = 1 and step_lease_until > now()) then 'running'
  when exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and state = 'active'
                and backend_type in ('client backend', 'pg_cron') and query_start < now() - interval '10 seconds') then 'busy'
  else public.cron_log_req('creator-orders-backfill', net.http_post(
    url := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/creator-orders-cron',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', public.get_gmv_cron_secret()),
    body := '{"backfill":true}'::jsonb,
    timeout_milliseconds := 300000))::text
end$c$);
end $$;

-- 应返回 1 行：active = true，cursor / total = 当前进度，waiting_prod_day = 是否还在等「商品表现」补数
select j.active, s.bf_cursor as cursor, s.bf_total as total,
       exists (select 1 from cron.job where jobname = 'prod-day-init') as waiting_prod_day
  from cron.job j, public.co_settings s where j.jobname = 'creator-orders-backfill' and s.id = 1;
-- 回退：select cron.unschedule('creator-orders-backfill');（剩余的照旧每天早晨补）
