-- 负责人 2026-12-16：每天新加坡 08:40（UTC 00:40）发飞书「48 小时内到期的推荐批准申样」（FEISHU_BOT_WEBHOOK 群）。
-- 落在 06:00–09:00 已唤醒窗口（08:30 授权与 08:50 余额之间），不单独唤醒数据库。
-- 路由 /api/public/hooks/sample-digest-cron 需 Publish 后才生效；tts-export 需 Lovable 部署（lite 模式 + 定时身份放行）。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/sample-digest-cron';
begin
  if exists (select 1 from cron.job where jobname = 'sample-digest') then
    perform cron.unschedule('sample-digest');
  end if;
  perform cron.schedule('sample-digest', '40 0 * * *',
    format('select public.cron_log_req(''sample-digest'', net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 300000));', url));
end $$;

select jobname, schedule, active from cron.job where jobname = 'sample-digest';
-- 回退：select cron.unschedule('sample-digest');
