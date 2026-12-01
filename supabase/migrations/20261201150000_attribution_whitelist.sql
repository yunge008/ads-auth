-- 人工归因白名单（负责人 2026-12-01）：最高优先级，VID / 达人昵称 / 达人用户名 × 归给 / 不归给 某同事。
--   · 归给 A：A 没登记过也归 A，先于 VID 强匹配与一切自动规则
--   · 不归给 B：B 登记了该 VID / 达人也不归 B，按其余来源继续判，都没有 → 未归因
-- 与飞书「BD剪辑奖金表测算」表格内 sheet「人工归因意见」双向同步（attribution-feishu sync-whitelist）。
-- 可重复执行。只给 service role 读写，RLS 开、无策略。

CREATE TABLE IF NOT EXISTS public.attribution_whitelist (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dim         text NOT NULL CHECK (dim IN ('VID', 'NICKNAME', 'HANDLE')),
  match_value text NOT NULL,                       -- 原文（飞书里填的）
  match_key   text NOT NULL,                       -- 归一化：VID 去空白；昵称/用户名小写去 @
  country     text NOT NULL DEFAULT '',            -- '' = 全部站点
  action      text NOT NULL CHECK (action IN ('ASSIGN', 'EXCLUDE')),
  staff_name  text NOT NULL,
  month_from  text CHECK (month_from IS NULL OR month_from ~ '^\d{4}-\d{2}$'),
  month_to    text CHECK (month_to IS NULL OR month_to ~ '^\d{4}-\d{2}$'),
  enabled     boolean NOT NULL DEFAULT true,
  reason      text,
  created_by  text,
  updated_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- 自然键唯一：飞书一行 = 维度 + 值 + 站点 + 动作 + 同事（飞书里不放系统 ID，改了这五项之一就是换了一条规则）
CREATE UNIQUE INDEX IF NOT EXISTS attribution_whitelist_nk ON public.attribution_whitelist (dim, match_key, country, action, staff_name);
ALTER TABLE public.attribution_whitelist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.attribution_whitelist FROM anon, authenticated;
GRANT ALL ON public.attribution_whitelist TO service_role;

-- 审查类型加「白名单冲突」（同一维度同时「归给」两个人）
ALTER TABLE public.attribution_review DROP CONSTRAINT IF EXISTS attribution_review_review_type_check;
ALTER TABLE public.attribution_review ADD CONSTRAINT attribution_review_review_type_check CHECK (review_type IN
  ('VID_DUAL_SOURCE', 'ALIAS_VOTE_CONFLICT', 'PROTECTION_GRAB', 'KEYTYPE_CONFLICT', 'HANDOVER_BOUNDARY', 'WHITELIST_CONFLICT'));

-- 飞书表名配置：占位行 MANUAL_OVERRIDE 启用为「人工归因意见」；绩效配置表迁到同一表格
UPDATE public.feishu_sheet_config SET
  spreadsheet_label = 'BD剪辑奖金表测算',
  spreadsheet_env   = 'FEISHU_PERF_SPREADSHEET_TOKEN',
  sheet_name        = '人工归因意见',
  read_range        = 'A:K',
  access            = 'READWRITE',
  enabled           = true,
  note              = '人工白名单，最高优先级。飞书为主：网页改动先读飞书再整表写回；每晚 23:00 随基础同步只读一次重建数据库。K 列系统写校验结果',
  column_map        = '[
    {"col":"A","field":"dim","note":"维度：VID / 达人昵称 / 达人用户名"},
    {"col":"B","field":"match_value","note":"值；VID 设成文本格式"},
    {"col":"C","field":"country","note":"站点英文简写，空 = 全部站点"},
    {"col":"D","field":"action","note":"归给 / 不归给"},
    {"col":"E","field":"staff_name","note":"同事，必须等于人员表姓名"},
    {"col":"F","field":"month_from","note":"起始月 YYYY-MM，空 = 不限"},
    {"col":"G","field":"month_to","note":"结束月 YYYY-MM，空 = 不限"},
    {"col":"H","field":"enabled","note":"启用 / 停用"},
    {"col":"I","field":"reason","note":"原因"},
    {"col":"J","field":"created_by","note":"填写人"},
    {"col":"K","field":"-","note":"系统校验（系统写）：✓ 已生效 / ✗ 原因"}
  ]'::jsonb,
  updated_at = now()
WHERE config_key = 'MANUAL_OVERRIDE';

UPDATE public.feishu_sheet_config SET
  spreadsheet_label = 'BD剪辑奖金表测算',
  note = COALESCE(note, '') || '（2026-12-01 起迁到「BD剪辑奖金表测算」表格，旧 wiki 表格不再读）',
  updated_at = now()
WHERE config_key = 'CONFIG' AND COALESCE(note, '') NOT LIKE '%2026-12-01 起迁到%';

-- AI 只读通道补授
SELECT public.ai_reader_refresh_grants();
