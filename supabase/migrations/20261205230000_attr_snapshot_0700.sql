-- 1205.569（阶段 B ④，负责人 2026-12-05 切到接口来源后）：归因每晚快照 新加坡 06:00 → 07:00（cron 写 UTC：22:00 → 23:00）。
-- 原因：gmv-api-daily 每月 1–3 号要抓两个月，实测跑到 05:58（12-01/02/03 最后更新 21:48～21:58 UTC），06:00 开快照会读到没抓完的批次；
-- 07:00 留 1 小时余量，也错开 06:40–07:00 的订单/财务入库（tts-daily-sync）。快照不调外部接口，不占限速桶。
-- 回退：把 '0 23 * * *' 改回 '0 22 * * *' 再跑一次。
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'attribution-snapshot-nightly'), schedule := '0 23 * * *');
select jobname, schedule from cron.job where jobname = 'attribution-snapshot-nightly';
