-- 1224.762 MX-NE、MX-SJ 接入每日入库与财务面板（负责人 12-24 已重新授权，订单接口实测 96/96 次成功），并加入历史试拉。
-- 不用 Publish。可重复跑。
-- ① 两店开每日入库、面板显示  ② 临时任务每 10 分钟回补 2026-08 起的数据，追平后自动删除  ③ 加入 2026-07、2025-12 试拉，并重新挂上试拉任务

update public.tts_shops set daily_sync = true where shop_id in ('7494206066492605792', '7494137288213169746');
update public.fin_shops set enabled = true where shop_id in ('7494206066492605792', '7494137288213169746');

insert into public.fin_hist_jobs(site, ym, part)
select s.site, m.ym, p.part from public.fin_shops s
cross join (values ('2026-07'), ('2025-12')) m(ym) cross join (values ('orders'), ('finance')) p(part)
where s.enabled on conflict do nothing;
update public.fin_hist_jobs set tries = 0, fired_at = null where done_at is null;

do $$ begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('fin-hist-tick', 'fin-hist-calc', 'tts-sync-mx-backfill');
  perform cron.schedule('fin-hist-tick', '* 2-13 * * *', 'select public.fin_hist_tick()');
  perform cron.schedule('fin-hist-calc', '* 2-13 * * *', $j$set statement_timeout = '8min'; select public.fin_hist_calc()$j$);
  -- 新加坡 10:00–21:59，两店订单 + 财务 4 项都追平、或过了 2 天，自动删除
  perform cron.schedule('tts-sync-mx-backfill', '*/10 2-13 * * *', format($cmd$
do $job$
begin
  if now() > %L::timestamptz or (select count(*) from public.tts_sync_state
      where kind in ('orders', 'finance') and watermark is not null
        and shop_id in ('7494206066492605792', '7494137288213169746')) >= 4 then
    perform cron.unschedule('tts-sync-mx-backfill');
  else
    perform public.cron_log_req('tts-sync-mx-backfill', net.http_post(
      url := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/tts-sync-cron',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', public.get_gmv_cron_secret()),
      body := '{"shop_ids":["7494206066492605792","7494137288213169746"]}'::jsonb, timeout_milliseconds := 600000));
  end if;
end $job$;
$cmd$, now() + interval '2 days'));
end $$;

-- 应返回 3 行、active 都是 true；last_run 里有 failed 就把结果发给 AI
select j.jobname, j.schedule, j.active,
  (select d.status || '：' || left(d.return_message, 200) from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1) as last_run
from cron.job j where j.jobname in ('fin-hist-tick', 'fin-hist-calc', 'tts-sync-mx-backfill') order by 1;

-- 回退：update public.tts_shops set daily_sync = false where shop_id in ('7494206066492605792','7494137288213169746');
--       update public.fin_shops set enabled = false where site in ('MX-NE','MX-SJ'); select cron.unschedule('tts-sync-mx-backfill');
