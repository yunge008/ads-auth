-- 1203.535：「达人归因表（归因记录）」移到「BD剪辑奖金表测算」表格（负责人 2026-12-03）
update public.feishu_sheet_config
   set spreadsheet_label = 'BD剪辑奖金表测算',
       spreadsheet_env   = 'FEISHU_PERF_SPREADSHEET_TOKEN',
       updated_at        = now()
 where config_key = 'OWNERSHIP';
