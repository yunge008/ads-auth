-- 需要授权素材每天写飞书「素材重新授权」（0102.864，负责人 2027-01-02）：新加坡 08:13（UTC 00:13）。
-- 先跑 20270102140000_ad_analysis.sql 并 Publish，再跑本文件。
-- 落在 06:00–09:00 已唤醒窗口；只读库 + 飞书（读 2 次、写 ≤5 次），不调 TikTok。
-- 回退：select cron.unschedule('ad-auth-sheet');
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/ad-analysis';
begin
  if exists (select 1 from cron.job where jobname = 'ad-auth-sheet') then
    perform cron.unschedule('ad-auth-sheet');
  end if;
  perform cron.schedule('ad-auth-sheet', '13 0 * * *',
    format('select public.cron_log_req(''ad-auth-sheet'', net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 120000));', url));
end $$;

select jobname, schedule, active from cron.job where jobname = 'ad-auth-sheet';
