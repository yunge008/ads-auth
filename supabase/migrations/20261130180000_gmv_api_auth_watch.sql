-- GMV MAX 每日任务：记住上次的「无授权连接广告户」清单，只在新出现缺口时发飞书（负责人 2026-11-30：避免老户没授权的报错再发生）。
ALTER TABLE public.gmv_api_daily_state ADD COLUMN IF NOT EXISTS auth_missing text[] NOT NULL DEFAULT '{}';
