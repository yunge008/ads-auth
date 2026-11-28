-- 达人归属表原子替换（1129.375）
-- 背景：2026-11-28 23:04 attribution-sync-creators 重建 creator_ownership 时被平台以 546
-- WORKER_RESOURCE_LIMIT 掐断。旧逻辑「先全删、再分 500 行一批插」不是原子操作，
-- 结果只写进 40 批（NICKNAME 19,495 + HANDLE 505，HANDLE 应约 1.8 万），23:30 快照读到半张表。
-- 现在：新结果先分批写进暂存表 creator_ownership_next（按 batch_id 区分），全部写完后
-- 调 swap_creator_ownership(batch) 在一个事务里删旧插新；中途任何一步失败，正式表保持上一版。

CREATE TABLE IF NOT EXISTS public.creator_ownership_next (
  batch_id uuid NOT NULL,
  key_type text NOT NULL,
  match_key text NOT NULL,
  display_name text,
  country text NOT NULL DEFAULT '',
  owner_bd text NOT NULL,
  first_register_date date,
  owner_last_register_date date,
  transfer_count integer NOT NULL DEFAULT 0,
  evidence jsonb,
  follower_count bigint,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS creator_ownership_next_batch_idx ON public.creator_ownership_next (batch_id);
-- 只给服务端（service_role 绕过 RLS）用；不开放任何策略
ALTER TABLE public.creator_ownership_next ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.creator_ownership_next FROM anon, authenticated;

-- 一个事务内：校验暂存批次非空 → 删旧 NICKNAME/HANDLE → 插新 → 清掉本批及一天前的残留批次
CREATE OR REPLACE FUNCTION public.swap_creator_ownership(p_batch uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM public.creator_ownership_next WHERE batch_id = p_batch;
  IF n = 0 THEN
    RAISE EXCEPTION 'creator_ownership_next 批次 % 为空，拒绝替换（会清空归属表）', p_batch;
  END IF;

  DELETE FROM public.creator_ownership WHERE key_type IN ('NICKNAME', 'HANDLE');
  INSERT INTO public.creator_ownership (
    key_type, match_key, display_name, country, owner_bd, first_register_date,
    owner_last_register_date, transfer_count, evidence, follower_count, resolved_at
  )
  SELECT key_type, match_key, display_name, country, owner_bd, first_register_date,
         owner_last_register_date, transfer_count, evidence, follower_count, resolved_at
  FROM public.creator_ownership_next
  WHERE batch_id = p_batch;

  DELETE FROM public.creator_ownership_next
  WHERE batch_id = p_batch OR created_at < now() - interval '1 day';
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.swap_creator_ownership(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.swap_creator_ownership(uuid) TO service_role;

-- 盘点登记来源：原来把 7.2 万行 source_sheet 全读进函数再去重，改成库里去重
CREATE OR REPLACE FUNCTION public.creator_registry_source_sheets()
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT source_sheet FROM public.creator_registry WHERE source_sheet IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.creator_registry_source_sheets() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.creator_registry_source_sheets() TO service_role;
