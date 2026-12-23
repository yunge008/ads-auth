-- 【先不要跑：等负责人审核面板后，决定开启飞书回写时才执行】
-- 每天新加坡 08:20 回写本月；每周一 08:24 回写上 2 个月。落在 06:00–09:00 已唤醒窗口，排在 07:30–07:49 面板数据刷新之后。
-- 目标 sheet 在 fin_settings（默认「汇总数据回写-日」「全站点汇总{yyyy}-日」）；改成正式表时改这两列即可。
update public.fin_settings set writeback_enabled = true where id = 1;
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/fin-writeback-cron';
  j record;
begin
  for j in select * from (values ('fin-writeback-daily', '20 0 * * *', 'current'), ('fin-writeback-weekly', '24 0 * * 1', 'previous2')) v(name, sched, scope) loop
    if exists (select 1 from cron.job where jobname = j.name) then perform cron.unschedule(j.name); end if;
    perform cron.schedule(j.name, j.sched,
      format('select public.cron_log_req(%L, net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := %L::jsonb, timeout_milliseconds := 120000));',
        j.name, url, json_build_object('scope', j.scope)));
  end loop;
end $$;
select jobname, schedule, active from cron.job where jobname like 'fin-writeback%';
-- 停用：select cron.unschedule('fin-writeback-daily'); select cron.unschedule('fin-writeback-weekly'); update public.fin_settings set writeback_enabled = false where id = 1;
