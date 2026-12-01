-- GMV Max 日报（2026-12-01，1201.429）：合并「素材成效」与「数据查阅 · GMV Max」，改读达人出单每 5 分钟同步的 co_daily
-- （BC-GMV MAX /gmv_max/report/get/，素材 × 商品 × 天，金额整数分）。原 gmv_max_vid_daily 自 2026-10-12 停更且已清空。
-- 一次返回一个 JSON（不受 PostgREST 1000 行上限影响）。只给 service role 调用（Edge Function gmv-max-daily）。可重复执行。
CREATE OR REPLACE FUNCTION public.gmv_daily_agg(
  _start date,
  _end date,
  _dim text DEFAULT 'country',          -- country | advertiser | vid | spu | day
  _countries text[] DEFAULT NULL,
  _limit int DEFAULT 300
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $$
  WITH d AS (
    SELECT * FROM public.co_daily
    WHERE stat_date BETWEEN _start AND _end
      AND (_countries IS NULL OR country = ANY(_countries))
  ),
  g AS (
    SELECT
      CASE _dim
        WHEN 'advertiser' THEN advertiser_id::text
        WHEN 'vid' THEN vid::text
        WHEN 'spu' THEN spu::text
        WHEN 'day' THEN stat_date::text
        ELSE country
      END AS k,
      min(country) AS country,
      count(DISTINCT country) AS sites,
      sum(gmv_c) / 100.0 AS gmv,
      sum(cost_c) / 100.0 AS cost,
      sum(orders) AS orders,
      count(DISTINCT vid) FILTER (WHERE cost_c > 0) AS vids,
      count(DISTINCT stat_date) AS days
    FROM d GROUP BY 1
  ),
  top AS (SELECT * FROM g ORDER BY gmv DESC, cost DESC LIMIT _limit),
  named AS (
    SELECT t.*,
      CASE _dim
        WHEN 'advertiser' THEN (SELECT s.advertiser_name FROM public.co_state s WHERE s.advertiser_id::text = t.k LIMIT 1)
        WHEN 'vid' THEN (SELECT coalesce(nullif(v.nickname, ''), v.handle) FROM public.co_vid v WHERE v.vid::text = t.k LIMIT 1)
        WHEN 'spu' THEN (SELECT m.product_name FROM public.sku_product_map m WHERE m.product_id = t.k AND m.product_name IS NOT NULL LIMIT 1)
        ELSE NULL
      END AS name,
      CASE _dim
        WHEN 'vid' THEN (SELECT v.handle FROM public.co_vid v WHERE v.vid::text = t.k LIMIT 1)
        WHEN 'spu' THEN (SELECT m.merchant_sku FROM public.sku_product_map m WHERE m.product_id = t.k AND m.merchant_sku IS NOT NULL LIMIT 1)
        ELSE NULL
      END AS sub
    FROM top t
  )
  SELECT jsonb_build_object(
    'rows', (SELECT coalesce(jsonb_agg(to_jsonb(n) ORDER BY n.gmv DESC, n.cost DESC), '[]'::jsonb) FROM named n),
    'row_count', (SELECT count(*) FROM g),
    'days', (SELECT coalesce(jsonb_agg(jsonb_build_object('d', x.stat_date, 'gmv', x.gmv, 'cost', x.cost, 'orders', x.orders) ORDER BY x.stat_date), '[]'::jsonb)
             FROM (SELECT stat_date, sum(gmv_c) / 100.0 AS gmv, sum(cost_c) / 100.0 AS cost, sum(orders) AS orders FROM d GROUP BY 1) x),
    'total', (SELECT jsonb_build_object('gmv', coalesce(sum(gmv_c), 0) / 100.0, 'cost', coalesce(sum(cost_c), 0) / 100.0, 'orders', coalesce(sum(orders), 0),
                                        'vids', count(DISTINCT vid) FILTER (WHERE cost_c > 0)) FROM d),
    'sites', (SELECT coalesce(jsonb_agg(DISTINCT country), '[]'::jsonb) FROM public.co_daily WHERE stat_date BETWEEN _start AND _end),
    'coverage', (SELECT jsonb_build_object('min', min(stat_date), 'max', max(stat_date)) FROM public.co_daily),
    'synced_at', (SELECT max(last_ok_at) FROM public.co_state)
  );
$$;
REVOKE ALL ON FUNCTION public.gmv_daily_agg(date, date, text, text[], int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gmv_daily_agg(date, date, text, text[], int) TO service_role;
