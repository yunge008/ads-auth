-- 达人出单 / GMV Max 日报历史回补（1203.476，负责人 2026-12-03：补 90 天，约 90MB 可接受）。
-- 进度存 co_settings.bf_*；creator-orders-cron 在本小时日常同步做完后，用 :00–:14、:30–:44 分钟槽逐户×天补（串行，不叠加 BC 报表调用）。
-- 回补覆盖：新加坡今天往前第 3 天 → 第 92 天（今天 / 昨天 / 前天由日常同步负责）。重跑本文件末尾的 update 即可重新开始。
alter table public.co_settings
  add column if not exists bf_from date,
  add column if not exists bf_to date,
  add column if not exists bf_cursor integer,
  add column if not exists bf_tries integer not null default 0,
  add column if not exists bf_total integer,
  add column if not exists bf_errors integer not null default 0,
  add column if not exists bf_updated_at timestamptz;

update public.co_settings
set bf_from = (now() at time zone 'Asia/Singapore')::date - 92,
    bf_to = (now() at time zone 'Asia/Singapore')::date - 3,
    bf_cursor = 0,
    bf_tries = 0,
    bf_errors = 0,
    bf_total = null
where id = 1;
