-- GMV Max 日报「广告组」改用真实组（1203.474，负责人：要有所有组，含已关闭）：
-- 达人出单同步时把每行所属广告组写进 co_daily.campaign_id，组名 / 状态存 co_campaign（全部组，含已关闭）。
-- gmv_daily_view 的 campaign 视图优先用 co_daily.campaign_id；旧行（本 migration 前同步的）没有组 id，
-- 退回按 gmm_campaign 组商品列表推算（只覆盖监控规则开了的站点）。同步每次覆盖今天 / 昨天 / 前天，
-- 更早日期要等回补后才有组 id。
alter table public.co_daily add column if not exists campaign_id bigint;

create table if not exists public.co_campaign (
  advertiser_id bigint not null,
  campaign_id bigint not null,
  country text,
  name text,
  status text,
  seen_at timestamptz default now(),
  primary key (advertiser_id, campaign_id)
);
alter table public.co_campaign enable row level security;

CREATE OR REPLACE FUNCTION public.gmv_daily_view(
  _start date,
  _end date,
  _view text DEFAULT 'country',   -- country | campaign | creator | vid | spu
  _countries text[] DEFAULT NULL,
  _spu text DEFAULT NULL,          -- vid 视图：只看这个商品（商品行展开）
  _limit int DEFAULT 500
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
    -- 1203.474：优先用同步时记下的 co_daily.campaign_id（全部组，含已关闭）；
    -- 之前同步的旧行没有 campaign_id → 退回按 gmm_campaign 组商品列表推算
    WITH d AS (
      SELECT * FROM co_daily WHERE stat_date BETWEEN _start AND _end AND (_countries IS NULL OR country = ANY(_countries))
    ), sp AS (
      SELECT DISTINCT ON (c.advertiser_id, u.spu) c.advertiser_id, u.spu, c.campaign_id
      FROM gmm_campaign c CROSS JOIN LATERAL unnest(c.spus) AS u(spu)
      WHERE coalesce(c.specific_type, '') <> 'ALL'
      ORDER BY c.advertiser_id, u.spu, (c.status = 'ENABLE') DESC, c.seen_at DESC NULLS LAST
    ), shop AS (
      SELECT DISTINCT ON (advertiser_id) advertiser_id, campaign_id
      FROM gmm_campaign WHERE specific_type = 'ALL'
      ORDER BY advertiser_id, (status = 'ENABLE') DESC, seen_at DESC NULLS LAST
    ), m AS (
      SELECT d.*, coalesce(d.campaign_id, sp.campaign_id, shop.campaign_id) AS cid
      FROM d LEFT JOIN sp ON d.campaign_id IS NULL AND sp.advertiser_id = d.advertiser_id AND sp.spu = d.spu
             LEFT JOIN shop ON d.campaign_id IS NULL AND shop.advertiser_id = d.advertiser_id
    ), g AS (
      SELECT coalesce(cid::text, 'none') AS k, min(advertiser_id) AS adv, min(country) AS country,
             sum(gmv_c) / 100.0 AS gmv, sum(cost_c) / 100.0 AS cost, sum(orders) AS orders,
             sum(imps) AS imps, sum(clicks) AS clicks,
             count(DISTINCT vid) FILTER (WHERE cost_c > 0) AS vids, count(DISTINCT spu) AS spus
      FROM m GROUP BY 1
    ), top AS (SELECT * FROM g ORDER BY gmv DESC, cost DESC LIMIT _limit)
    SELECT jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'k', t.k, 'country', t.country, 'gmv', t.gmv, 'cost', t.cost, 'orders', t.orders, 'imps', t.imps, 'clicks', t.clicks,
                  'vids', t.vids, 'spus', t.spus,
                  'name', coalesce(cc.name, c.name), 'status', coalesce(cc.status, c.status),
                  'specific_type', c.specific_type, 'roas_bid', c.roas_bid,
                  'adv_name', (SELECT s.advertiser_name FROM co_state s WHERE s.advertiser_id = t.adv LIMIT 1)
                ) ORDER BY t.gmv DESC, t.cost DESC), '[]'::jsonb)
               FROM top t
               LEFT JOIN gmm_campaign c ON c.campaign_id::text = t.k
               LEFT JOIN co_campaign cc ON cc.campaign_id::text = t.k),
      'row_count', (SELECT count(*) FROM g)
    ) INTO res;
    RETURN res;
  END IF;

  IF _view = 'creator' THEN
    WITH d AS (
      SELECT d.*, v.handle, v.nickname FROM co_daily d LEFT JOIN co_vid v ON v.vid = d.vid
      WHERE d.stat_date BETWEEN _start AND _end AND (_countries IS NULL OR d.country = ANY(_countries))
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
REVOKE ALL ON FUNCTION public.gmv_daily_view(date, date, text, text[], text, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gmv_daily_view(date, date, text, text[], text, int) TO service_role;
