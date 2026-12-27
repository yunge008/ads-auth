-- 1227.817 评价每晚同步挪到 03:10–04:00 窗口之后（负责人 12-27 批准）
-- 原：新加坡 00:35 / 01:35 / 02:35（`35 16,17,18 * * *`），三次各自唤醒数据库约 20 分钟。
-- 新：新加坡 04:10 / 04:20 / 04:30（`10,20,30 20 * * *`），紧接 03:10 令牌刷新 + 03:15–03:59 GMV API 窗口，
--     数据库不用另外醒三次，估每天少醒约 1 小时（约 2.3 积分/月，按 0.0775/小时）。
-- 每次路由内最多跑 8 分钟，间隔 10 分钟不重叠；GMV API 03:59 收尾后才开始，Shop analytics 不同时调用。
-- 只改时间，命令（含 cron_log_req 记录）不变。
select cron.alter_job((select jobid from cron.job where jobname = 'reviews-nightly'), schedule := '10,20,30 20 * * *');
-- 核对：应为 10,20,30 20 * * *，active = true
select jobname, schedule, active from cron.job where jobname = 'reviews-nightly';
-- 回退：select cron.alter_job((select jobid from cron.job where jobname = 'reviews-nightly'), schedule := '35 16,17,18 * * *');
