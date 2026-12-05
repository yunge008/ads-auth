-- 刻字跟进（负责人 2026-12-05）：飞书「客服处理」下拉加 已无刻字发货 / 已取消 / 沟通N次；该列每次变化 → 更新飞书「最近检查」列。
-- 记录上次读到的值与发现变化的时间（检查时比对，精度 = 每轮检查间隔）。可重复执行。
alter table public.engrave_followups add column if not exists cs_status text;
alter table public.engrave_followups add column if not exists cs_changed_at timestamptz;
