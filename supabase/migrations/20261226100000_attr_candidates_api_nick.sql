-- 归因快照预筛补「接口用户名 → 昵称」（1226.805）
-- 问题：接口来源的达人名是用户名。预筛只拿这个名字去查归属表 / 别名表，查不到就直接记「未归因达人」、不送引擎判定，
--       所以 1205.563 已定的「用户名没登记 → 用同一 VID 的昵称对照」一直没生效。
--       例：PH kuya.jewelry 用户名没登记，昵称 Kuya Jewelry 有登记 → 10 月（Excel 昵称）归林乐欣，11 月起（接口）掉进未归因。
-- 改法：同站点同用户名下任一 VID 的昵称（co_vid）在归属表 / 别名表里 → 该用户名的行也送引擎判。归谁仍由引擎决定。
-- 只影响接口来源的行；Excel 来源的月份不变。已生成的快照不变，下一次重算才生效。
-- 回退：重跑 20260914200000_snapshot_chunked_judge.sql 里的 attribution_month_keys_ext 定义。
CREATE OR REPLACE FUNCTION public.attribution_month_keys_ext(_month text)
RETURNS TABLE(country text, vid text, account_name text, creative_type text, posted_at timestamptz, ctype text, is_candidate boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '180s'
AS $function$
  WITH keys AS (
    SELECT
      a.country,
      a.vid,
      a.account_name,
      a.creative_type,
      min(a.posted_at) AS posted_at,
      bool_or(u.source = 'api') AS is_api,
      public.attribution_norm_name(a.account_name) AS nm,
      public.attribution_norm_site(a.country) AS site,
      public.attribution_norm_creative_type(a.creative_type) AS ctype
    FROM public.ad_upload_agg a
    JOIN public.ad_uploads u ON u.id = a.upload_id AND u.status = 'READY'
    WHERE a.month = _month
    GROUP BY a.country, a.vid, a.account_name, a.creative_type
  ),
  marked AS (
    SELECT k.*,
           k.vid <> '' AND (
             EXISTS (SELECT 1 FROM public.creator_registry g WHERE g.vid = k.vid)
             OR EXISTS (SELECT 1 FROM public.staff_vid_map m WHERE m.vid = k.vid)
           ) AS vid_hit
    FROM keys k
  ),
  vote_names AS (
    SELECT DISTINCT m.site, m.nm
    FROM marked m
    WHERE m.vid_hit AND m.ctype = 'video' AND m.nm <> ''
  ),
  known_names AS MATERIALIZED (
    SELECT public.attribution_norm_site(c.country) AS site, c.match_key AS nm FROM public.creator_ownership c
    UNION
    SELECT public.attribution_norm_site(al.country), al.alias_norm FROM public.creator_alias al
  ),
  -- 接口行：用户名 → 它名下任一 VID 的昵称有登记归属
  api_vids AS MATERIALIZED (
    SELECT DISTINCT m.site, m.nm,
           CASE WHEN m.vid ~ '^[0-9]{1,19}$' AND m.vid::numeric <= 9223372036854775807 THEN m.vid::bigint END AS vid
    FROM marked m
    WHERE m.is_api AND m.nm <> ''
  ),
  api_nicks AS MATERIALIZED (
    SELECT DISTINCT h.site, h.nm, public.attribution_norm_name(v.nickname) AS nick
    FROM api_vids h
    JOIN public.co_vid v ON v.vid = h.vid AND v.nickname IS NOT NULL
  ),
  nick_names AS MATERIALIZED (
    SELECT DISTINCT h.site, h.nm
    FROM api_nicks h
    WHERE h.nick <> '' AND (h.site, h.nick) IN (SELECT n.site, n.nm FROM known_names n WHERE n.site IS NOT NULL AND n.nm IS NOT NULL)
  )
  SELECT
    m.country,
    m.vid,
    m.account_name,
    m.creative_type,
    m.posted_at,
    m.ctype,
    (
      m.vid_hit
      OR (
        m.nm <> '' AND (
          (m.site, m.nm) IN (SELECT c.site, c.nm FROM known_names c WHERE c.site IS NOT NULL AND c.nm IS NOT NULL)
          OR (m.site, m.nm) IN (SELECT v.site, v.nm FROM vote_names v)
          OR (m.site, m.nm) IN (SELECT x.site, x.nm FROM nick_names x)
        )
      )
    ) AS is_candidate
  FROM marked m;
$function$;

REVOKE ALL ON FUNCTION public.attribution_month_keys_ext(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_month_keys_ext(text) TO service_role;
