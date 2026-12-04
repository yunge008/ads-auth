-- 2026-12-04（1204.548）归因判定键支持「一行按天拆给多人」（负责人 N2/D9：发样当月、转移当月按天折算）。
-- 只加能力，不改任何数字：引擎不拆分时每个键仍只有 part=0、比例 [0,1)，与原来完全相同。
--   · attribution_run_keys 加 part / share_from / share_to，主键加 part（同一键可有多段）
--   · write_run_keys 收这三列（不传 = 0 / 0 / 1）
--   · apply_run 按 [share_from, share_to) 拆金额；订单 = floor(总×to) − floor(总×from)，各段相加恰好等于原值；行数只记在第 0 段
-- 回退：先 git revert 引擎提交并重新部署 attribution-upload，再跑本文件末尾注释里的回退 SQL。

ALTER TABLE public.attribution_run_keys
  ADD COLUMN IF NOT EXISTS part smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS share_from numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS share_to numeric NOT NULL DEFAULT 1;

ALTER TABLE public.attribution_run_keys DROP CONSTRAINT IF EXISTS attribution_run_keys_pkey;
ALTER TABLE public.attribution_run_keys ADD PRIMARY KEY (run_id, country, vid, account_name, creative_type, part);

CREATE OR REPLACE FUNCTION public.attribution_write_run_keys(_run_id uuid, _rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '120s'
AS $$
DECLARE
  _n integer;
BEGIN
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
  FROM jsonb_to_recordset(_rows) AS r(
    country text, vid text, account_name text, creative_type text,
    bucket text, staff text, role text, match_type text, handover_applied boolean,
    part smallint, share_from numeric, share_to numeric
  );
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END;
$$;

REVOKE ALL ON FUNCTION public.attribution_write_run_keys(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_write_run_keys(uuid, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.attribution_apply_run(_run_id uuid, _month text)
RETURNS TABLE (
  bucket text, staff text, role text, match_type text, country text, currency text,
  has_rate boolean,
  gmv_native numeric, cost_native numeric, gmv_usd numeric, cost_usd numeric,
  orders bigint, rows_count bigint, vids integer, creators integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
BEGIN
  DELETE FROM public.attribution_run_rows WHERE run_id = _run_id;

  INSERT INTO public.attribution_run_rows (
    run_id, month, country, vid, account_name, product_id, creative_type, currency,
    rows_count, cost, gross_revenue, orders, cost_usd, gmv_usd, has_rate,
    bucket, staff, role, match_type, handover_applied, posted_at
  )
  SELECT
    _run_id,
    _month,
    a.country,
    a.vid,
    a.account_name,
    '',
    a.creative_type,
    CASE WHEN count(DISTINCT a.currency) = 1 THEN min(a.currency) ELSE 'MIXED' END,
    CASE WHEN coalesce(k.part, 0) = 0 THEN sum(a.rows_count)::integer ELSE 0 END,
    sum(a.cost) * (coalesce(k.share_to, 1) - coalesce(k.share_from, 0)),
    sum(a.gross_revenue) * (coalesce(k.share_to, 1) - coalesce(k.share_from, 0)),
    (floor(sum(a.orders) * coalesce(k.share_to, 1) + 1e-9) - floor(sum(a.orders) * coalesce(k.share_from, 0) + 1e-9))::bigint,
    sum(a.cost_usd) * (coalesce(k.share_to, 1) - coalesce(k.share_from, 0)),
    sum(a.gmv_usd) * (coalesce(k.share_to, 1) - coalesce(k.share_from, 0)),
    bool_and(a.usd_rate IS NOT NULL),
    coalesce(k.bucket, 'UNMATCHED'),
    k.staff,
    k.role,
    k.match_type,
    coalesce(k.handover_applied, false),
    min(a.posted_at)
  FROM public.ad_upload_agg a
  JOIN public.ad_uploads u ON u.id = a.upload_id AND u.status = 'READY'
  LEFT JOIN public.attribution_run_keys k
    ON k.run_id = _run_id
   AND k.country = a.country
   AND k.vid = a.vid
   AND k.account_name = a.account_name
   AND k.creative_type = a.creative_type
  WHERE a.month = _month
  GROUP BY
    a.country, a.vid, a.account_name, a.creative_type,
    k.bucket, k.staff, k.role, k.match_type, k.handover_applied,
    k.part, k.share_from, k.share_to;

  RETURN QUERY
  SELECT
    x.bucket, x.staff, x.role, x.match_type, x.country, x.currency, x.has_rate,
    sum(x.gross_revenue), sum(x.cost), sum(x.gmv_usd), sum(x.cost_usd),
    sum(x.orders)::bigint, sum(x.rows_count)::bigint,
    0, 0
  FROM public.attribution_run_rows x
  WHERE x.run_id = _run_id
  GROUP BY x.bucket, x.staff, x.role, x.match_type, x.country, x.currency, x.has_rate;
END;
$$;

REVOKE ALL ON FUNCTION public.attribution_apply_run(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_apply_run(uuid, text) TO service_role;

-- 回退 SQL（只在引擎已回退、没有多段键时执行）：
-- DELETE FROM public.attribution_run_keys WHERE part > 0;
-- ALTER TABLE public.attribution_run_keys DROP CONSTRAINT attribution_run_keys_pkey;
-- ALTER TABLE public.attribution_run_keys ADD PRIMARY KEY (run_id, country, vid, account_name, creative_type);
-- （函数恢复：重跑 20260913133516 的 attribution_apply_run 与 20260914160000 的 attribution_write_run_keys 定义；新加的三列留着无害）
