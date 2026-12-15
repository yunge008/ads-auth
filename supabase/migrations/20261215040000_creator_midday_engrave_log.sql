-- 负责人 2026-12-15：达人出单跟在刻字跟进后，新加坡 12:00、17:00 各加一轮「只刷今天」（方案 A，先测一周）。
-- 本文件可单独跑（已含 20261215030000 的内容：刻字跟进改 08/12/17 点并启用；那份没跑就不用再跑）。
-- ① 刻字跟进：新加坡 08:00/12:00/17:00（UTC 0,4,9）+ 接入 cron_req_log（以前没有调用记录，测不出用时）
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/engrave-followup-cron';
begin
  if exists (select 1 from cron.job where jobname = 'engrave-followup') then
    perform cron.unschedule('engrave-followup');
  end if;
  perform cron.schedule('engrave-followup', '0 0,4,9 * * *',
    format('select public.cron_log_req(''engrave-followup'', net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 300000));', url));
end $$;

-- ② 达人出单同一时刻只允许一步在跑（12-14/15 06:40 一步跑了 5 分钟，和 06:45 那步撞键）：服务端租约 6 分钟，正常结束即释放
alter table public.co_settings add column if not exists step_lease_until timestamptz;

-- ③ 轮次 = 新加坡日期 + 时段：d = 06–08 点（整轮 3 天），n = 12–16 点、e = 17 点后（只刷今天）
create or replace function public.co_slot(t timestamptz) returns text
language sql immutable as $$
  select case when t is null then null else
    to_char(t at time zone 'Asia/Singapore', 'YYYY-MM-DD') || '|' ||
    case when extract(hour from t at time zone 'Asia/Singapore') < 9 then 'd'
         when extract(hour from t at time zone 'Asia/Singapore') < 17 then 'n' else 'e' end end
$$;

-- ④ 新任务 creator-orders-midday：新加坡 12:02–12:20、17:02–17:20 每分钟检查，本轮做完即不再请求
--    （刻字跟进 12:00/17:00 已唤醒数据库；请求体、密钥、日志沿用 creator-orders-step）
do $$
declare base text;
begin
  select rtrim(split_part(command, '/* dispatch_1213 */', 1), E'; \t\r\n') into base
    from cron.job where jobname = 'creator-orders-step';
  if base is null or base !~* 'cron_log_req\(''creator-orders-step''' then
    raise exception '找不到 creator-orders-step 原命令，未建 creator-orders-midday';
  end if;
  if exists (select 1 from cron.job where jobname = 'creator-orders-midday') then
    perform cron.unschedule('creator-orders-midday');
  end if;
  perform cron.schedule('creator-orders-midday', '2-20 4,9 * * *',
    replace(base, '''creator-orders-step''', '''creator-orders-midday''') || $c$
/* dispatch_1215 */
where exists (
  select 1 from public.co_settings
   where id = 1
     and (step_lease_until is null or step_lease_until < now())
     and (public.co_slot(cycle_started_at) is distinct from public.co_slot(now())
          or sync_cursor is not null or names_cursor is not null)
);$c$);
end $$;

select jobname, schedule, active from cron.job
 where jobname in ('engrave-followup', 'creator-orders-step', 'creator-orders-midday') order by jobname;
-- 回退：select cron.unschedule('creator-orders-midday');
