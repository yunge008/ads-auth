-- 临时回补再加 4 轮（负责人 2026-12-23：在数据库使用期间多加几轮）：新加坡 01:04 / 01:16 / 02:04 / 02:16（00:35–02:40 已唤醒窗口，避开 reviews 00:35/01:35/02:35）
-- 连同 08:04 / 08:16 共 6 轮。回补完成后由 AI 给撤销 SQL。
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'tts-sync-backfill'), schedule := '4,16 0,17,18 * * *');
select jobname, schedule, active from cron.job where jobname in ('tts-daily-sync', 'tts-sync-backfill');
