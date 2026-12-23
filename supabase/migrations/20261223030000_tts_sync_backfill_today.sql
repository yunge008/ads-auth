-- 今天内把 7 店回补跑完（负责人 2026-12-23：可额外唤醒数据库，约 2 积分以内）。
-- 每 10 分钟一轮（单轮上限 8 分钟，不重叠），只在 UTC 12-23 的 01–16 点（新加坡 09:00–次日 00:59）；
-- 7 店订单 + 财务共 14 项全部追平后自动删除本任务，不用手动撤。替换掉临时任务 tts-sync-backfill（20261223010000 / 20261223020000）。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/tts-sync-cron';
begin
  if exists (select 1 from cron.job where jobname = 'tts-sync-backfill') then
    perform cron.unschedule('tts-sync-backfill');
  end if;
  perform cron.schedule('tts-sync-backfill', '*/10 1-16 23 12 *', format($cmd$
do $job$
begin
  if (select count(*) from public.tts_sync_state
      where kind in ('orders', 'finance') and watermark is not null
        and shop_id in ('8646920450130020342','7494720669361540086','8646920450052491254','7496238521581733988',
                        '8647747183617214371','7496190506723674735','7496202524765031009')) >= 14 then
    perform cron.unschedule('tts-sync-backfill');
  else
    perform public.cron_log_req('tts-sync-backfill', net.http_post(
      url := %L,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', public.get_gmv_cron_secret()),
      body := '{}'::jsonb, timeout_milliseconds := 600000));
  end if;
end $job$;
$cmd$, url));
end $$;
select jobname, schedule, active from cron.job where jobname like 'tts%';
