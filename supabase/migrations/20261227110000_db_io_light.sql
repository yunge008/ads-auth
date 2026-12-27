-- 1227.812 不升级数据库的低风险减负（负责人 12-27：不升 Mini）
-- ① 营收利润表月度重算排序/汇总时内存不够，就把中间结果写到磁盘临时文件（12-23 起累计约 6.8GB）。
--   只给这两个函数放宽到 32MB；同一时间只有一个在跑（advisory lock），Tiny 0.5GB 内存够用。
--   注意：以后 create or replace 这两个函数时会把这条设置冲掉，要在函数头里补上 set work_mem = '32MB'。
alter function public.fin_refresh_month(text, text) set work_mem = '32MB';
alter function public.fin_refresh_next(int) set work_mem = '32MB';

-- ② 归因暂存表索引膨胀：行很少，索引却很大（attribution_run_keys 2MB 数据配 99MB 索引）。
--   重建只是收回磁盘，结果不变；重建时会短暂锁表，避开新加坡 06:00–08:00 快照、23:00 同步。
reindex table public.attribution_run_keys;
reindex table public.attribution_run_candidates;
reindex table public.ad_upload_rows;

-- 核对：应看到两行 {work_mem=32MB}；三张表合计应从约 224MB 降到几 MB
select p.proname, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('fin_refresh_month', 'fin_refresh_next');
select relname, pg_size_pretty(pg_total_relation_size(oid)) from pg_class
  where relname in ('attribution_run_keys', 'attribution_run_candidates', 'ad_upload_rows');

-- 回退：alter function public.fin_refresh_month(text, text) reset work_mem; alter function public.fin_refresh_next(int) reset work_mem;
