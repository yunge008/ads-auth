-- 归因快照预筛补「人工白名单 归给」（0102.865）
-- 问题：预筛只查登记表 / 归属表 / 别名 / 接口昵称。白名单「归给 A」的素材如果从没登记过，就不送引擎、直接记未归因，
--       与「没登记过也归 A、最高优先级」的规则矛盾；页面「预览命中」却显示命中。
--       例：白名单加「VID 7012345678901234567 归给 陈晓桃」，这条 VID 没人登记、达人也没登记 → 重算后仍是未归因。
-- 改法：命中启用中「归给」规则（VID / 昵称 / 用户名 / 通配，含用户名 → 登记昵称、用户名 → VID 展开）的行也送引擎判。
--       这里只多送、不定归属，站点与同一维度冲突仍由引擎决定。
-- 不处理「不归给」：没进预筛的行本来就没归人，排除与否结果一样。
-- 当前没有「归给」规则 → 送引擎的行与改之前完全相同，已有数字不变。
-- 回退：依次重跑 20261226100000_attr_candidates_api_nick.sql、20261227190000_attr_keys_ext_work_mem.sql。
CREATE OR REPLACE FUNCTION public.attribution_month_keys_ext(_month text)
RETURNS TABLE(country text, vid text, account_name text, creative_type text, posted_at timestamptz, ctype text, is_candidate boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '180s'
SET work_mem TO '32MB'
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
  ),
  -- 白名单「归给」：prefix 非空 = 通配（值以 * 结尾，按前缀匹配）
  wl AS MATERIALIZED (
    SELECT w.dim,
           CASE WHEN w.dim = 'VID' THEN w.match_key ELSE ltrim(public.attribution_norm_name(w.match_key), '@') END AS k,
           CASE WHEN w.dim <> 'VID' AND w.match_key LIKE '%*'
                THEN nullif(rtrim(ltrim(public.attribution_norm_name(w.match_key), '@'), '*'), '') END AS prefix
    FROM public.attribution_whitelist w
    WHERE w.enabled AND w.action = 'ASSIGN'
      AND (w.month_from IS NULL OR _month >= w.month_from)
      AND (w.month_to IS NULL OR _month <= w.month_to)
  ),
  wl_names AS MATERIALIZED (
    SELECT w.k AS nm FROM wl w WHERE w.dim <> 'VID' AND w.prefix IS NULL AND w.k <> ''
    UNION
    -- 用户名规则 → 登记表同一行的昵称（Excel 来源只有昵称）
    SELECT ltrim(g.nickname_norm, '@')
    FROM public.creator_registry g
    JOIN wl w ON w.dim = 'HANDLE'
      AND (ltrim(g.handle_norm, '@') = w.k OR starts_with(ltrim(g.handle_norm, '@'), w.prefix))
    WHERE g.nickname_norm <> '' AND EXISTS (SELECT 1 FROM wl x WHERE x.dim = 'HANDLE')
  ),
  wl_vids AS MATERIALIZED (
    SELECT w.k AS vid FROM wl w WHERE w.dim = 'VID' AND w.k <> ''
    UNION
    -- 用户名规则 → 视频接口查到的该用户名名下 VID
    SELECT v.vid::text
    FROM public.co_vid v
    JOIN wl w ON w.dim = 'HANDLE'
      AND (ltrim(lower(v.handle), '@') = w.k OR starts_with(ltrim(lower(v.handle), '@'), w.prefix))
    WHERE EXISTS (SELECT 1 FROM wl x WHERE x.dim = 'HANDLE')
    UNION
    -- 用户名通配 → 接口来源各月里该用户名名下 VID（与引擎展开口径一致）
    SELECT a.vid
    FROM public.ad_upload_agg_nz a
    JOIN public.ad_uploads u ON u.id = a.upload_id AND u.source = 'api'
    JOIN wl w ON w.dim = 'HANDLE' AND starts_with(ltrim(lower(a.account_name), '@'), w.prefix)
    WHERE a.vid <> '' AND EXISTS (SELECT 1 FROM wl x WHERE x.dim = 'HANDLE' AND x.prefix IS NOT NULL)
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
      OR (m.vid <> '' AND m.vid IN (SELECT x.vid FROM wl_vids x))
      OR (
        m.nm <> '' AND (
          (m.site, m.nm) IN (SELECT c.site, c.nm FROM known_names c WHERE c.site IS NOT NULL AND c.nm IS NOT NULL)
          OR (m.site, m.nm) IN (SELECT v.site, v.nm FROM vote_names v)
          OR (m.site, m.nm) IN (SELECT x.site, x.nm FROM nick_names x)
          OR ltrim(m.nm, '@') IN (SELECT x.nm FROM wl_names x)
          OR EXISTS (SELECT 1 FROM wl w WHERE w.prefix IS NOT NULL AND starts_with(ltrim(m.nm, '@'), w.prefix))
        )
      )
    ) AS is_candidate
  FROM marked m;
$function$;

REVOKE ALL ON FUNCTION public.attribution_month_keys_ext(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_month_keys_ext(text) TO service_role;

-- 核对：应看到 whitelist = true、work_mem=32MB
SELECT position('attribution_whitelist' IN prosrc) > 0 AS whitelist, proconfig
FROM pg_proc WHERE oid = 'public.attribution_month_keys_ext(text)'::regprocedure;
