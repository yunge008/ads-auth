-- 归因快照预筛提速（1227.825）：1226.805 的改法在线上排序内存 2MB 下，登记名单（约 5 万条）放不进内存哈希，变成逐条扫描。
-- 本地同数据同内存：改 1226.805 前 1.4 秒 → 之后 35 秒 → 加本设置 0.8 秒，候选逐行一致。
-- 只改这一个函数的内存上限，不改判定、不改数字。以后 create or replace 该函数要在函数头里保留 set work_mem。
alter function public.attribution_month_keys_ext(text) set work_mem = '32MB';

-- 核对：应看到 work_mem=32MB
select proconfig from pg_proc where oid = 'public.attribution_month_keys_ext(text)'::regprocedure;

-- 回退：alter function public.attribution_month_keys_ext(text) reset work_mem;
