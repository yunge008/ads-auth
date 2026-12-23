-- 财务订单页「回写飞书」：开启手动回写，目标先指向两个测试 sheet（正式表不动）。不建定时任务。
update public.fin_settings set writeback_enabled = true, summary_sheet = '面板回写测试-明细', tk_sheet = '面板回写测试-总表' where id = 1;
select writeback_enabled, summary_sheet, tk_sheet from public.fin_settings where id = 1;
-- 回退：update public.fin_settings set writeback_enabled = false where id = 1;
