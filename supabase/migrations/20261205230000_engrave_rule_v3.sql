-- 刻字跟进登记规则第 3 版（负责人 2026-12-05，变更）：刻字 ≥ min_engraved(2) 件，或 刻字 ≥1 件且客户留言为空；商家备注非空不登记。
-- min_items 改为 1（不再限整单件数）。已登记但不符合新规则的单，下一轮自动关闭（原因「不符合规则」）。可重复执行。
alter table public.engrave_followup_settings add column if not exists min_engraved int not null default 2;
alter table public.engrave_followup_settings add column if not exists single_no_msg boolean not null default true;
update public.engrave_followup_settings set min_items = 1, min_engraved = 2, single_no_msg = true where id = 1;
