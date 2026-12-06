-- 1206.585：归因快照分片「写判定结果 + 标记分片完成」合并成一个事务，可重复执行。
-- 原来两步各一次调用：写入成功、删分片之前请求被打断（网关 150 秒 / 546 / 网络），重试时同一片再写一次
-- → 撞 attribution_run_keys_pkey → 整次快照停住，10 分钟后被标「后台重算进程已中断」（12-06 8 月两次）。
-- 现在：同一片加事务级咨询锁；该片已被别的调用提交过就直接跳过；写入用 ON CONFLICT 覆盖。
-- 函数不存在时 attribution-upload 退回旧的两步写法，所以 SQL 与函数部署先后不限。
CREATE OR REPLACE FUNCTION public.attribution_commit_chunk(_run_id uuid, _country text, _chunk integer, _rows jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '120s'
AS $$
DECLARE
  _left bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(_run_id::text || '|' || _country || '|' || _chunk::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.attribution_run_candidates
    WHERE run_id = _run_id AND country = _country AND chunk_no = _chunk
  ) THEN
    INSERT INTO public.attribution_run_keys (
      run_id, country, vid, account_name, creative_type,
      bucket, staff, role, match_type, handover_applied,
      part, share_from, share_to
    )
    SELECT
      _run_id,
      coalesce(r.country, ''),
      coalesce(r.vid, ''),
      coalesce(r.account_name, ''),
      coalesce(r.creative_type, ''),
      coalesce(r.bucket, 'UNMATCHED'),
      r.staff,
      r.role,
      r.match_type,
      coalesce(r.handover_applied, false),
      coalesce(r.part, 0),
      coalesce(r.share_from, 0),
      coalesce(r.share_to, 1)
    FROM jsonb_to_recordset(coalesce(_rows, '[]'::jsonb)) AS r(
      country text, vid text, account_name text, creative_type text,
      bucket text, staff text, role text, match_type text, handover_applied boolean,
      part smallint, share_from numeric, share_to numeric
    )
    ON CONFLICT (run_id, country, vid, account_name, creative_type, part) DO UPDATE SET
      bucket = EXCLUDED.bucket,
      staff = EXCLUDED.staff,
      role = EXCLUDED.role,
      match_type = EXCLUDED.match_type,
      handover_applied = EXCLUDED.handover_applied,
      share_from = EXCLUDED.share_from,
      share_to = EXCLUDED.share_to;

    DELETE FROM public.attribution_run_candidates
    WHERE run_id = _run_id AND country = _country AND chunk_no = _chunk;
  END IF;

  SELECT count(*) INTO _left FROM public.attribution_run_candidates WHERE run_id = _run_id;
  RETURN _left;
END;
$$;

REVOKE ALL ON FUNCTION public.attribution_commit_chunk(uuid, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_commit_chunk(uuid, text, integer, jsonb) TO service_role;

-- 回退：DROP FUNCTION public.attribution_commit_chunk(uuid, text, integer, jsonb);（函数会自动退回旧写法）
