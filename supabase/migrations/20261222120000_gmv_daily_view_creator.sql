-- GMV Max 日报：展开达人看不到长尾素材（1222.728）。原来页面只在「站点 GMV 前 500 个素材」里按达人过滤，
-- PH 12-15～21 有出单的 862 位达人里 582 位展开为空。gmv_daily_view 加参数 _creator，由数据库按达人取素材。
-- 其余内容与 20261203160000 相同；旧 7 参数版本删除（新参数有默认值，旧版 Edge Function 照常可用）。
-- 回退：重新执行 20261203160000 前先 DROP FUNCTION public.gmv_daily_view(date, date, text, text[], text, int, text, text);
DROP FUNCTION IF EXISTS public.gmv_daily_view(date, date, text, text[], text, int, text);

CREATE OR REPLACE FUNCTION public.gmv_daily_view(
  _start date,
  _end date,
  _view text DEFAULT 'country',   -- country | campaign | creator | vid | spu
  _countries text[] DEFAULT NULL,
  _spu text DEFAULT NULL,          -- vid 视图：只看这个商品（商品行展开）
  _limit int DEFAULT 500,
  _campaign text DEFAULT NULL,     -- 只看这个广告组（'none' = 未记录组）；1203.475
  _creator text DEFAULT NULL       -- vid 视图：只看这个达人（用户名 / '#card' 商品卡 / '#unknown' 未识别，与 creator 视图的 k 相同）；1222.728
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $$
DECLARE
  s0 date := least(_start, _end - 6);   -- 走势至少 7 天
  res jsonb;
BEGIN

  IF _view = 'country' THEN
    WITH d AS (
      SELECT * FROM co_daily WHERE stat_date BETWEEN _start AND _end AND (_countries IS NULL OR country = ANY(_countries))
    ), g AS (
      SELECT country AS k, sum(gmv_c) / 100.0 AS gmv, sum(cost_c) / 100.0 AS cost, sum(orders) AS orders,
             sum(imps) AS imps, sum(clicks) AS clicks, count(DISTINCT vid) FILTER (WHERE cost_c > 0) AS vids
      FROM d GROUP BY 1
    )
    SELECT jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.gmv DESC), '[]'::jsonb) FROM g),
      'row_count', (SELECT count(*) FROM g),
      'days', (SELECT coalesce(jsonb_agg(jsonb_build_object('d', x.stat_date, 'gmv', x.gmv, 'cost', x.cost, 'orders', x.orders) ORDER BY x.stat_date), '[]'::jsonb)
               FROM (SELECT stat_date, sum(gmv_c) / 100.0 AS gmv, sum(cost_c) / 100.0 AS cost, sum(orders) AS orders FROM d GROUP BY 1) x),
      'total', (SELECT jsonb_build_object('gmv', coalesce(sum(gmv_c), 0) / 100.0, 'cost', coalesce(sum(cost_c), 0) / 100.0, 'orders', coalesce(sum(orders), 0),
                                          'imps', coalesce(sum(imps), 0), 'clicks', coalesce(sum(clicks), 0),
                                          'vids', count(DISTINCT vid) FILTER (WHERE cost_c > 0)) FROM d),
      'sites', (SELECT coalesce(jsonb_agg(DISTINCT country), '[]'::jsonb) FROM co_daily WHERE stat_date BETWEEN _start AND _end),
      'coverage', (SELECT jsonb_build_object('min', min(stat_date), 'max', max(stat_date)) FROM co_daily),
      'synced_at', (SELECT max(last_ok_at) FROM co_state)
    ) INTO res;
    RETURN res;
  END IF;

  IF _view = 'campaign' THEN
    -- 1203.475（负责人定）：只用同步时记下的 co_daily.campaign_id + co_campaign（全部组、最新状态），不再关联监控规则；
    -- 所选站点下没有数据的组也列出（数值为 0），12-03 前同步的旧行没有组 id → 「未记录组」
    WITH d AS (
      SELECT * FROM co_daily WHERE stat_date BETWEEN _start AND _end AND (_countries IS NULL OR country = ANY(_countries))
    ), g AS (
      SELECT coalesce(campaign_id::text, 'none') AS k, min(advertiser_id) AS adv, min(country) AS country,
             sum(gmv_c) / 100.0 AS gmv, sum(cost_c) / 100.0 AS cost, sum(orders) AS orders,
             sum(imps) AS imps, sum(clicks) AS clicks,
             count(DISTINCT vid) FILTER (WHERE cost_c > 0) AS vids, count(DISTINCT spu) AS spus
      FROM d GROUP BY 1
    ), z AS (   -- 没数据的组
      SELECT c.campaign_id::text AS k, c.advertiser_id AS adv, c.country, 0::numeric AS gmv, 0::numeric AS cost, 0::bigint AS orders,
             0::bigint AS imps, 0::bigint AS clicks, 0::bigint AS vids, 0::bigint AS spus
      FROM co_campaign c
      WHERE (_countries IS NULL OR c.country = ANY(_countries))
        AND NOT EXISTS (SELECT 1 FROM g WHERE g.k = c.campaign_id::text)
    ), allg AS (SELECT * FROM g UNION ALL SELECT * FROM z),
    top AS (SELECT * FROM allg ORDER BY gmv DESC, cost DESC LIMIT _limit)
    SELECT jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'k', t.k, 'country', t.country, 'gmv', t.gmv, 'cost', t.cost, 'orders', t.orders, 'imps', t.imps, 'clicks', t.clicks,
                  'vids', t.vids, 'spus', t.spus,
                  'name', cc.name, 'status', cc.status, 'seen_at', cc.seen_at,
                  'adv_name', (SELECT s.advertiser_name FROM co_state s WHERE s.advertiser_id = t.adv LIMIT 1)
                ) ORDER BY t.gmv DESC, t.cost DESC, (cc.status = 'ENABLE') DESC, cc.name), '[]'::jsonb)
               FROM top t
               LEFT JOIN co_campaign cc ON cc.campaign_id::text = t.k),
      'row_count', (SELECT count(*) FROM allg)
    ) INTO res;
    RETURN res;
  END IF;

  IF _view = 'creator' THEN
    WITH d AS (
      SELECT d.*, v.handle, v.nickname FROM co_daily d LEFT JOIN co_vid v ON v.vid = d.vid
      WHERE d.stat_date BETWEEN _start AND _end AND (_countries IS NULL OR d.country = ANY(_countries))
        AND (_campaign IS NULL OR (_campaign = 'none' AND d.campaign_id IS NULL) OR d.campaign_id::text = _campaign)
    ), g AS (
      SELECT CASE WHEN vid = -1 THEN '#card' ELSE coalesce(nullif(handle, ''), '#unknown') END AS k,
             min(country) AS country, max(nickname) AS name,
             sum(gmv_c) / 100.0 AS gmv, sum(cost_c) / 100.0 AS cost, sum(orders) AS orders,
             sum(imps) AS imps, sum(clicks) AS clicks, count(DISTINCT vid) FILTER (WHERE cost_c > 0) AS vids
      FROM d GROUP BY 1
    )
    SELECT jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.gmv DESC, t.cost DESC), '[]'::jsonb)
               FROM (SELECT * FROM g ORDER BY gmv DESC, cost DESC LIMIT _limit) t),
      'row_count', (SELECT count(*) FROM g)
    ) INTO res;
    RETURN res;
  END IF;

  IF _view IN ('vid', 'spu') THEN
    WITH w AS (   -- 走势窗口（≥ 7 天）
      SELECT * FROM co_daily
      WHERE stat_date BETWEEN s0 AND _end AND (_countries IS NULL OR country = ANY(_countries))
        AND (_spu IS NULL OR spu::text = _spu)
        AND (_campaign IS NULL OR (_campaign = 'none' AND campaign_id IS NULL) OR campaign_id::text = _campaign)
        AND (_creator IS NULL
          OR (_creator = '#card' AND vid = -1)
          OR (_creator = '#unknown' AND vid <> -1 AND NOT EXISTS (SELECT 1 FROM co_vid c WHERE c.vid = co_daily.vid AND c.handle <> ''))
          OR vid IN (SELECT c.vid FROM co_vid c WHERE c.handle = _creator AND c.vid <> -1))
    ), d AS (SELECT * FROM w WHERE stat_date >= _start),
    g AS (
      SELECT CASE WHEN _view = 'vid' THEN vid::text ELSE spu::text END AS k,
             min(country) AS country, count(DISTINCT country) AS sites,
             sum(gmv_c) / 100.0 AS gmv, sum(cost_c) / 100.0 AS cost, sum(orders) AS orders,
             sum(imps) AS imps, sum(clicks) AS clicks,
             count(DISTINCT CASE WHEN _view = 'vid' THEN spu ELSE vid END) AS n_other,
             count(DISTINCT vid) FILTER (WHERE cost_c > 0) AS vids
      FROM d GROUP BY 1
    ), top AS (SELECT * FROM g ORDER BY gmv DESC, cost DESC LIMIT _limit),
    -- vid 视图：每个 VID 取 GMV 最大的商品作主商品；spu 视图：主商品就是自己
    main AS (
      SELECT DISTINCT ON (k) k, spu FROM (
        SELECT CASE WHEN _view = 'vid' THEN vid::text ELSE spu::text END AS k, spu, sum(gmv_c) AS gc, sum(cost_c) AS cc
        FROM d GROUP BY 1, 2
      ) x WHERE k IN (SELECT k FROM top) ORDER BY k, gc DESC, cc DESC
    ),
    ser AS (
      SELECT k, jsonb_agg(jsonb_build_array(stat_date, gmv) ORDER BY stat_date) AS series FROM (
        SELECT CASE WHEN _view = 'vid' THEN vid::text ELSE spu::text END AS k, stat_date, sum(gmv_c) / 100.0 AS gmv
        FROM w GROUP BY 1, 2
      ) y WHERE k IN (SELECT k FROM top) GROUP BY k
    )
    SELECT jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'k', t.k, 'country', t.country, 'sites', t.sites, 'gmv', t.gmv, 'cost', t.cost, 'orders', t.orders,
                  'imps', t.imps, 'clicks', t.clicks, 'n_other', t.n_other, 'vids', t.vids,
                  'spu', mn.spu::text,
                  'title', (SELECT p.product_name FROM sku_product_map p WHERE p.product_id = mn.spu::text AND p.product_name IS NOT NULL LIMIT 1),
                  'sku', (SELECT p.merchant_sku FROM sku_product_map p WHERE p.product_id = mn.spu::text AND p.merchant_sku IS NOT NULL ORDER BY p.id LIMIT 1),
                  'handle', CASE WHEN _view = 'vid' THEN v.handle END,
                  'nickname', CASE WHEN _view = 'vid' THEN v.nickname END,
                  'series', s.series
                ) ORDER BY t.gmv DESC, t.cost DESC), '[]'::jsonb)
               FROM top t
               LEFT JOIN main mn ON mn.k = t.k
               LEFT JOIN co_vid v ON _view = 'vid' AND t.k <> '-1' AND v.vid = t.k::bigint
               LEFT JOIN ser s ON s.k = t.k),
      'row_count', (SELECT count(*) FROM g),
      'series_start', s0
    ) INTO res;
    RETURN res;
  END IF;

  RAISE EXCEPTION 'unknown view %', _view;
END $$;
REVOKE ALL ON FUNCTION public.gmv_daily_view(date, date, text, text[], text, int, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gmv_daily_view(date, date, text, text[], text, int, text, text) TO service_role;
NOTIFY pgrst, 'reload schema';
