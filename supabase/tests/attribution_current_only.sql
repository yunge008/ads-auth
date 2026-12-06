-- Read-only checks: division by zero fails if a required rule is violated.
SELECT 1 / CASE WHEN count(*) = 1 THEN 1 ELSE 0 END AS current_month_job_kept
FROM cron.job
WHERE jobname = 'attribution-snapshot-nightly' AND active AND schedule = '0 23 * * *'
  AND substring(command FROM '"offset"\s*:\s*([0-9]+)') = '0'
  AND substring(command FROM '"count"\s*:\s*([0-9]+)') = '1';
SELECT 1 / CASE WHEN count(*) = 1 THEN 1 ELSE 0 END AS previous_month_job_paused
FROM cron.job WHERE jobname = 'attribution-snapshot-nightly-2' AND NOT active;
SELECT 1 / CASE WHEN count(*) = 1 THEN 1 ELSE 0 END AS two_months_ago_job_paused
FROM cron.job WHERE jobname = 'attribution-snapshot-nightly-3' AND NOT active;