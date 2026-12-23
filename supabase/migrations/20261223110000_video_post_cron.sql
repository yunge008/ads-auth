-- 视频发布定时（1223.741，负责人 2026-12-16 定：只在已唤醒窗口发）。先跑 20261223100000，再 Publish，最后跑本文件。
-- 新加坡 06:00–08:55 每 5 分钟（UTC 22、23、0 点）+ 23:00 / 23:05 / 23:10（UTC 15 点）；没有到点任务时约 7 条轻量查询就返回，都在已唤醒窗口内。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/video-post-cron';
  j record;
begin
  for j in select * from (values ('video-post-morning', '*/5 22,23,0 * * *'), ('video-post-night', '0,5,10 15 * * *')) v(name, expr) loop
    if exists (select 1 from cron.job where jobname = j.name) then
      perform cron.unschedule(j.name);
    end if;
    perform cron.schedule(j.name, j.expr,
      format('select public.cron_log_req(%L, net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 280000));', j.name, url));
  end loop;
end $$;

select jobname, schedule, active from cron.job where jobname like 'video-post-%';
-- 回退：select cron.unschedule(jobname) from cron.job where jobname like 'video-post-%';
