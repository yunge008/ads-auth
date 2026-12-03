-- 1203.537：「归因审查」也移到「BD剪辑奖金表测算」表格（负责人已在该表格新建空 sheet「归因审查」）
update public.feishu_sheet_config
   set spreadsheet_label = 'BD剪辑奖金表测算',
       spreadsheet_env   = 'FEISHU_PERF_SPREADSHEET_TOKEN',
       read_range        = 'A:L',
       updated_at        = now()
 where config_key = 'REVIEWS';
-- 达人归因表列调整为 A:K
update public.feishu_sheet_config
   set read_range = 'A:K',
       column_map = '[{"col":"A","field":"key_type","note":"类型（昵称/用户名/别名）"},{"col":"B","field":"display_name","note":"名称"},{"col":"C","field":"match_key","note":"归一化键"},{"col":"D","field":"country","note":"站点"},{"col":"E","field":"owner_bd","note":"当前 BD"},{"col":"F","field":"first_date","note":"首次登记"},{"col":"G","field":"owner_last_date","note":"当前 BD 最后登记"},{"col":"H","field":"protect_until","note":"保护期至（最后登记 + 89 天）"},{"col":"I","field":"verdict","note":"结论"},{"col":"J","field":"process","note":"判定过程"},{"col":"K","field":"handover_note","note":"站点交接"}]'::jsonb,
       updated_at = now()
 where config_key = 'OWNERSHIP';
