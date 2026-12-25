-- 营收利润表：飞书的成本、汇率、费用等配置每天存一份（负责人 12-25：每天跟飞书同步一次即可，**变更**：原来每次打开页面现读）。
-- 写入：① tts-sync-cron（已有的 tts-daily-sync，新加坡 06:40，失败 06:52 再试），不新增定时任务 ② 页面点刷新按钮。只在读取成功时覆盖。
-- 没跑本文件时页面照旧每次现读飞书。可重复跑。
create table if not exists public.fin_feishu_snapshot (
  id smallint primary key default 1 check (id = 1),
  tables jsonb not null,
  synced_at timestamptz not null default now()
);
alter table public.fin_feishu_snapshot enable row level security;
revoke all on public.fin_feishu_snapshot from anon, authenticated;
grant all on public.fin_feishu_snapshot to service_role;
select public.ai_reader_refresh_grants();
-- 应返回 1 行 ok
select 'ok' as result, count(*) as snapshots from public.fin_feishu_snapshot;
-- 回退：drop table public.fin_feishu_snapshot;（页面自动回到每次现读飞书）
