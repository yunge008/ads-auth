-- 1205.553：快照「聚合」按站点分段执行，避免单次 RPC 超过网关时限（upstream request timeout）。
-- 背景：attribution_apply_run 一次写整月明细（09 月约 19 万行、08 月 25 万行），耗时 110～170 秒，
--       12-03 06 月、12-04 09 月两次在这一步被网关掐断。逻辑与 attribution_apply_run 完全相同，只是按 country 分段 + 汇总单独取。
-- 不改任何数字。函数不存在时 attribution-upload 自动退回旧的 attribution_apply_run（部署顺序无要求）。

-- ① 本月有哪些站点（只看 READY 批次）
CREATE OR REPLACE FUNCTION public.attribution_apply_run_countries(_month text)
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(array_agg(DISTINCT a.country ORDER BY a.country), '{}')
  FROM public.ad_upload_agg a
  JOIN public.ad_uploads u ON u.id = a.upload_id AND u.status = 'READY'
  WHERE a.month = _month;
$$;

-- ② 写一个站点的明细（先删该站点旧行，可重跑）
CREATE OR REPLACE FUNCTION public.attribution_apply_run_country(_run_id uuid, _month text, _country text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.attribution_run_rows WHERE run_id = _run_id AND country = _country;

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
    AND a.country = _country
  GROUP BY
    a.country, a.vid, a.account_name, a.creative_type,
    k.bucket, k.staff, k.role, k.match_type, k.handover_applied,
    k.part, k.share_from, k.share_to;

  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- ③ 紧凑汇总（与 attribution_apply_run 的 RETURN QUERY 相同）
CREATE OR REPLACE FUNCTION public.attribution_run_compact(_run_id uuid)
RETURNS TABLE (
  bucket text, staff text, role text, match_type text, country text, currency text,
  has_rate boolean,
  gmv_native numeric, cost_native numeric, gmv_usd numeric, cost_usd numeric,
  orders bigint, rows_count bigint, vids integer, creators integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    x.bucket, x.staff, x.role, x.match_type, x.country, x.currency, x.has_rate,
    sum(x.gross_revenue), sum(x.cost), sum(x.gmv_usd), sum(x.cost_usd),
    sum(x.orders)::bigint, sum(x.rows_count)::bigint,
    0, 0
  FROM public.attribution_run_rows x
  WHERE x.run_id = _run_id
  GROUP BY x.bucket, x.staff, x.role, x.match_type, x.country, x.currency, x.has_rate;
$$;

REVOKE ALL ON FUNCTION public.attribution_apply_run_countries(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attribution_apply_run_country(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attribution_run_compact(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_apply_run_countries(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.attribution_apply_run_country(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.attribution_run_compact(uuid) TO service_role;

-- 回退：DROP FUNCTION public.attribution_apply_run_countries(text);
--       DROP FUNCTION public.attribution_apply_run_country(uuid, text, text);
--       DROP FUNCTION public.attribution_run_compact(uuid);
-- （函数没了 attribution-upload 自动走旧的 attribution_apply_run）
