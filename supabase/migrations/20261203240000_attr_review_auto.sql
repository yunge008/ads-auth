-- 归因审查：规则能判的不再让人判（负责人 2026-12-03）
-- status 新增 AUTO（规则已定，审查页默认不列、不计待处理）、STALE（重算后不再出现的旧项）。
ALTER TABLE public.attribution_review DROP CONSTRAINT IF EXISTS attribution_review_status_check;
ALTER TABLE public.attribution_review
  ADD CONSTRAINT attribution_review_status_check CHECK (status IN ('OPEN','RESOLVED','AUTO','STALE'));

-- 一次性：这几类本来就按既定规则处理（保护期 90 天 / 昵称优先 / 建联表优先 / 保持已有别名），现有 OPEN 直接转 AUTO。
-- 「同一昵称多人 VID 证据」「VID 双登记」要新引擎重算后才能判，不在这里改。
UPDATE public.attribution_review
   SET status = 'AUTO', detail = detail || '{"auto": true}'::jsonb
 WHERE status = 'OPEN'
   AND (review_type IN ('PROTECTION_GRAB', 'KEYTYPE_CONFLICT')
        OR (review_type = 'ALIAS_VOTE_CONFLICT' AND detail->>'kind' IN ('vs_registry', 'vs_existing_alias')));
