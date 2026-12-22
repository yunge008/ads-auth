-- 1222.730 飞书 U 列切到 GitHub Actions（负责人 2026-12-22「可以切换到github」）：
-- Cloudflare Worker xinpin-u-cron 已设 DISPATCH_MODE=write（新加坡 08:05–21:05 每小时由 GitHub 写 U 列），
-- 停用 Lovable 的 xinpin-u-10min（只停不删，便于回退）。
select cron.alter_job((select jobid from cron.job where jobname = 'xinpin-u-10min'), active := false);
select jobname, schedule, active from cron.job where jobname = 'xinpin-u-10min';
-- 回退：select cron.alter_job((select jobid from cron.job where jobname = 'xinpin-u-10min'), active := true);
--       并把 Worker 变量 DISPATCH_MODE 改回 dryrun（或删掉）。
