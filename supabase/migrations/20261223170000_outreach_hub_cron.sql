-- 达人建联第 3–5 步定时（负责人 2026-12-23）：每天新加坡 08:00–08:58 每 2 分钟同步一步，08:59 发重点达人跟进提醒。
-- 只读 TikTok（计划 / 联盟订单 / 会话查询），不建计划、不发消息；提醒开关默认关（重点达人 → 设置），关着时这一次直接返回。
-- 落在 06:00–09:00 已唤醒窗口，不单独唤醒数据库；当天同步完后的空步只查一行状态。
-- 前提：先跑 20261223160000_outreach_hub.sql、部署 Edge Function outreach-hub、Publish（路由 outreach-hub-cron）。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/outreach-hub-cron';
  j record;
begin
  for j in select * from (values
    ('outreach-hub-sync', '0-58/2 0 * * *', '{}'),
    ('outreach-hub-remind', '59 0 * * *', '{"mode":"remind"}')
  ) v(name, sched, body) loop
    if exists (select 1 from cron.job where jobname = j.name) then
      perform cron.unschedule(j.name);
    end if;
    perform cron.schedule(j.name, j.sched,
      format('select public.cron_log_req(%L, net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := %L::jsonb, timeout_milliseconds := 170000));', j.name, url, j.body));
  end loop;
end $$;

select jobname, schedule, active from cron.job where jobname like 'outreach-hub-%' order by jobname;
-- 回退：select cron.unschedule('outreach-hub-sync'); select cron.unschedule('outreach-hub-remind');
