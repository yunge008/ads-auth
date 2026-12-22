-- 临时：7 店回补期间每天多跑 2 轮订单/财务入库（1222.738）。新加坡 08:04 / 08:16（UTC 00:04 / 00:16），
-- 落在 06:00–09:00 已唤醒窗口，08:30 授权前结束（每轮上限约 8.5 分钟）。回补完成后由 AI 给撤销 SQL（cron.unschedule('tts-sync-backfill')）。
-- 与 tts-daily-sync 同一路由：已追平的店只跑增量（几秒），其余时间给回补中的店。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/tts-sync-cron';
begin
  if exists (select 1 from cron.job where jobname = 'tts-sync-backfill') then
    perform cron.unschedule('tts-sync-backfill');
  end if;
  perform cron.schedule('tts-sync-backfill', '4,16 0 * * *',
    format('select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 600000);', url));
end $$;
select jobname, schedule, active from cron.job where jobname in ('tts-daily-sync', 'tts-sync-backfill');
