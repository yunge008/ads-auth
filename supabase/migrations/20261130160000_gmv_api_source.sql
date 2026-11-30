-- GMV MAX 素材数据自动抓取 阶段 B ①：接口数据作为「虚拟上传」进入归因，按 站点×月 在 Excel / 接口 两个来源间切换。
-- 规则：docs/AUTO_DATA_PLAN.md 第二节「阶段 B」。
-- 2026-11-30 首次执行报 42501「未授权」（末尾误用 ai_db_refresh_grants），整段已回滚、未生效；本文件改后重跑，可重复执行。
--
-- 做法（不改归因引擎、不改任何读 ad_uploads.status='READY' 的函数）：
--   1. ad_uploads 加 source（excel | api），status 增加 STANDBY（已生成、不参与归因）。
--   2. attribution_source_mode：每个 站点×月 用哪个来源，默认 excel（= 现状）。
--   3. 触发器：任何上传变成 READY 时，来源不是该 站点×月 当前来源的，自动改成 STANDBY
--      → 切到接口后再上传 Excel 校对，也不会与接口数据重复计入；接口数据在切换前一律 STANDBY。
--   4. gmv_api_upload_build(batch_id)：把一个已完成的接口抓取批次（gmv_max_material_agg）+ co_vid 的
--      handle / 发布时间写成一份 source='api' 的上传，复用 Excel 同一套归并函数；同 站点×月 只留最新一份接口上传。
--   5. attribution_set_source(country, month, source, by)：切换来源（负责人在 SQL Editor 执行，对账通过后才切）。
--   6. gmv_api_daily：每日定时任务的进度表（每天 × 站点 × 月 一行）。

-- ---------- 1. ad_uploads ----------
ALTER TABLE public.ad_uploads ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'excel';
ALTER TABLE public.ad_uploads DROP CONSTRAINT IF EXISTS ad_uploads_source_check;
ALTER TABLE public.ad_uploads ADD CONSTRAINT ad_uploads_source_check CHECK (source IN ('excel', 'api'));
ALTER TABLE public.ad_uploads DROP CONSTRAINT IF EXISTS ad_uploads_status_check;
ALTER TABLE public.ad_uploads ADD CONSTRAINT ad_uploads_status_check
  CHECK (status IN ('UPLOADING', 'READY', 'FAILED', 'STANDBY'));

-- ---------- 2. 来源开关 ----------
CREATE TABLE IF NOT EXISTS public.attribution_source_mode (
  country text NOT NULL,
  month   text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  source  text NOT NULL CHECK (source IN ('excel', 'api')),
  set_at  timestamptz NOT NULL DEFAULT now(),
  set_by  text,
  PRIMARY KEY (country, month)
);
ALTER TABLE public.attribution_source_mode ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service role only" ON public.attribution_source_mode;
CREATE POLICY "service role only" ON public.attribution_source_mode FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.attribution_source_mode FROM anon, authenticated;
GRANT ALL ON public.attribution_source_mode TO service_role;

-- ---------- 3. 触发器：非当前来源的上传不许 READY ----------
CREATE OR REPLACE FUNCTION public.ad_uploads_source_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _mode text;
BEGIN
  IF NEW.status = 'READY' THEN
    SELECT m.source INTO _mode FROM public.attribution_source_mode m
     WHERE m.country = NEW.country AND m.month = NEW.month;
    IF coalesce(NEW.source, 'excel') <> coalesce(_mode, 'excel') THEN
      NEW.status := 'STANDBY';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ad_uploads_source_guard ON public.ad_uploads;
CREATE TRIGGER ad_uploads_source_guard BEFORE INSERT OR UPDATE OF status ON public.ad_uploads
  FOR EACH ROW EXECUTE FUNCTION public.ad_uploads_source_guard();

-- ---------- 4. 接口批次 → 虚拟上传 ----------
CREATE OR REPLACE FUNCTION public.gmv_api_upload_build(_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
DECLARE
  b record;
  _id uuid;
  _bad int;
  _raw bigint;
  _agg int;
  _cost numeric;
  _rev numeric;
  _missing text[];
  _no_ident int;
  _status text;
  _old int;
BEGIN
  SELECT * INTO b FROM public.gmv_max_material_batches WHERE id = _batch_id;
  IF NOT FOUND THEN RAISE EXCEPTION '接口批次不存在: %', _batch_id; END IF;
  IF b.status <> 'READY' THEN RAISE EXCEPTION '接口批次未完成（%）', b.status; END IF;
  SELECT count(*) INTO _bad FROM jsonb_array_elements(b.advertisers) a WHERE a->>'status' <> 'DONE';
  IF _bad > 0 THEN RAISE EXCEPTION '有 % 个广告户没有取完，不生成（数据不全会少算）', _bad; END IF;

  INSERT INTO public.ad_uploads (file_name, country, month, uploaded_by, period_start, period_end, note, status, source)
  VALUES ('API ' || b.country || ' ' || b.month, b.country, b.month, 'api',
          (b.month || '-01')::date, ((b.month || '-01')::date + interval '1 month - 1 day')::date,
          'batch ' || _batch_id, 'UPLOADING', 'api')
  RETURNING id INTO _id;

  -- 明细：内容类型按对账同一推断（item_id = -1 → 商品卡；15–20 位数字 → 视频），达人名 = co_vid.handle，
  -- 发布时间 = co_vid.posted_local（站点当地时间，按 Excel 同一写法存：当地时刻原样记为 UTC）
  INSERT INTO public.ad_upload_rows (upload_id, row_no, campaign_id, product_id, creative_type, vid, tt_account_name,
                                     posted_at, cost, orders, gross_revenue, impressions, clicks, currency)
  SELECT _id,
         row_number() OVER (ORDER BY m.id)::int,
         m.campaign_id,
         m.product_id,
         c.ct,
         CASE WHEN c.ct = 'product_card' THEN '' ELSE m.item_id END,
         coalesce(nullif(btrim(v.handle), ''), nullif(btrim(m.account_name), ''), ''),
         CASE WHEN v.posted_local ~ '^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}'
              THEN (replace(left(v.posted_local, 16), 'T', ' ') || ':00')::timestamp AT TIME ZONE 'UTC' END,
         m.cost, m.orders, m.gross_revenue, m.impressions, m.clicks,
         upper(coalesce(nullif(btrim(m.currency), ''), 'USD'))
  FROM public.gmv_max_material_agg m
  CROSS JOIN LATERAL (
    SELECT CASE WHEN m.creative_type <> '' THEN m.creative_type
                WHEN m.item_id = '-1' THEN 'product_card'
                WHEN m.item_id ~ '^\d{15,20}$' THEN 'video'
                ELSE '' END AS ct
  ) c
  LEFT JOIN public.co_vid v
    ON v.vid = CASE WHEN m.item_id ~ '^\d{1,19}$' AND m.item_id::numeric <= 9223372036854775807
                    THEN m.item_id::bigint END
  WHERE m.batch_id = _batch_id;

  SELECT count(*) INTO _no_ident FROM public.ad_upload_rows r
   WHERE r.upload_id = _id AND r.creative_type = 'video' AND (r.tt_account_name = '' OR r.posted_at IS NULL);

  -- 残差：campaign 合计 − 明细合计（拆不到商品/VID 的金额，与对账报告同一口径），每户一行「N/A」
  INSERT INTO public.ad_upload_rows (upload_id, row_no, campaign_id, product_id, creative_type, vid, tt_account_name,
                                     cost, orders, gross_revenue, currency)
  SELECT _id, 1000000 + row_number() OVER ()::int, '', 'N/A', '', '', '',
         t.cost - coalesce(d.cost, 0), (t.orders - coalesce(d.orders, 0))::int, t.gmv - coalesce(d.gmv, 0),
         coalesce(d.cur, (SELECT k FROM jsonb_object_keys(coalesce(b.fields->'currencies', '{}'::jsonb)) k LIMIT 1), 'USD')
  FROM (
    SELECT a->>'advertiser_id' AS adv,
           sum((x.value->>'cost')::numeric) AS cost,
           sum((x.value->>'orders')::numeric) AS orders,
           sum((x.value->>'gross_revenue')::numeric) AS gmv
    FROM jsonb_array_elements(b.advertisers) a
    CROSS JOIN LATERAL jsonb_each(coalesce(a->'campaign_totals', '{}'::jsonb)) x
    GROUP BY 1
  ) t
  LEFT JOIN (
    SELECT advertiser_id AS adv, sum(cost) cost, sum(orders) orders, sum(gross_revenue) gmv,
           mode() WITHIN GROUP (ORDER BY upper(coalesce(nullif(btrim(currency), ''), 'USD'))) cur
    FROM public.gmv_max_material_agg WHERE batch_id = _batch_id GROUP BY 1
  ) d ON d.adv = t.adv
  WHERE abs(t.cost - coalesce(d.cost, 0)) >= 0.005
     OR abs(t.gmv - coalesce(d.gmv, 0)) >= 0.005
     OR t.orders <> coalesce(d.orders, 0);

  PERFORM public.attribution_build_upload_agg_part(_id, 1, 0);
  SELECT f.agg_rows, f.raw_rows, f.total_cost_usd, f.total_revenue_usd, f.missing_currencies
    INTO _agg, _raw, _cost, _rev, _missing
  FROM public.attribution_finalize_mark(_id) f;
  IF coalesce(array_length(_missing, 1), 0) > 0 THEN
    RAISE EXCEPTION '缺少汇率配置：%', array_to_string(_missing, '、');
  END IF;
  -- finalize_mark 置 READY；触发器按来源开关决定 READY / STANDBY
  SELECT status INTO _status FROM public.ad_uploads WHERE id = _id;
  DELETE FROM public.ad_upload_rows WHERE upload_id = _id;

  -- 同 站点×月 只留最新一份接口上传；更早的接口批次明细删掉（对账报告留在 batches.report）
  DELETE FROM public.ad_uploads u
   WHERE u.country = b.country AND u.month = b.month AND u.source = 'api' AND u.id <> _id;
  GET DIAGNOSTICS _old = ROW_COUNT;
  DELETE FROM public.gmv_max_material_agg g
   USING public.gmv_max_material_batches ob
   WHERE g.batch_id = ob.id AND ob.country = b.country AND ob.month = b.month
     AND ob.id <> _batch_id AND ob.started_at < b.started_at;

  RETURN jsonb_build_object('upload_id', _id, 'status', _status, 'raw_rows', _raw, 'agg_rows', _agg,
                            'cost_usd', round(_cost, 2), 'gmv_usd', round(_rev, 2),
                            'video_rows_without_identity', _no_ident, 'replaced_api_uploads', _old);
END;
$$;
REVOKE ALL ON FUNCTION public.gmv_api_upload_build(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gmv_api_upload_build(uuid) TO service_role;

-- ---------- 5. 切换来源 ----------
CREATE OR REPLACE FUNCTION public.attribution_set_source(_country text, _month text, _source text, _by text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _ready int;
  _standby int;
BEGIN
  IF _source NOT IN ('excel', 'api') THEN RAISE EXCEPTION 'source 只能是 excel / api'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ad_uploads WHERE country = _country AND month = _month
                   AND source = _source AND status IN ('READY', 'STANDBY')) THEN
    RAISE EXCEPTION '% % 没有来源为 % 的已完成数据，不能切换', _country, _month, _source;
  END IF;
  INSERT INTO public.attribution_source_mode (country, month, source, set_by)
  VALUES (_country, _month, _source, _by)
  ON CONFLICT (country, month) DO UPDATE SET source = excluded.source, set_at = now(), set_by = excluded.set_by;
  -- 先全部置 READY，触发器把非当前来源的改回 STANDBY
  UPDATE public.ad_uploads SET status = 'READY'
   WHERE country = _country AND month = _month AND status IN ('READY', 'STANDBY');
  SELECT count(*) FILTER (WHERE status = 'READY'), count(*) FILTER (WHERE status = 'STANDBY')
    INTO _ready, _standby
  FROM public.ad_uploads WHERE country = _country AND month = _month;
  RETURN jsonb_build_object('country', _country, 'month', _month, 'source', _source,
                            'ready_uploads', _ready, 'standby_uploads', _standby);
END;
$$;
REVOKE ALL ON FUNCTION public.attribution_set_source(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_set_source(text, text, text, text) TO service_role;

-- ---------- 6. 每日任务进度 ----------
CREATE TABLE IF NOT EXISTS public.gmv_api_daily (
  run_date   date NOT NULL,             -- 新加坡日期
  country    text NOT NULL,
  month      text NOT NULL,
  phase      text NOT NULL DEFAULT 'fetch' CHECK (phase IN ('fetch', 'ident', 'build', 'reconcile', 'done', 'failed')),
  batch_id   uuid,
  upload_id  uuid,
  tries      int NOT NULL DEFAULT 0,
  error      text,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_date, country, month)
);
-- 自防重入（同一时刻只跑一个调用；不是限速锁）+ 当天汇总是否已发飞书
CREATE TABLE IF NOT EXISTS public.gmv_api_daily_state (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  lease_until timestamptz,
  notified_date date
);
INSERT INTO public.gmv_api_daily_state (id) VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE public.gmv_api_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gmv_api_daily_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gmv_api_daily, public.gmv_api_daily_state FROM anon, authenticated;
GRANT ALL ON public.gmv_api_daily, public.gmv_api_daily_state TO service_role;

-- AI 只读通道补授（SQL Editor 里用 ai_reader_refresh_grants；ai_db_refresh_grants 要 AI 口令头，在 SQL Editor 会报「未授权」）
SELECT public.ai_reader_refresh_grants();

-- ---------- 7. 定时：新加坡 03:15–05:58，每小时 :15–:28、:45–:58 每分钟一次（每次 ≤45 秒，自防重入） ----------
-- 错峰（docs/API_RATE_LIMITS.md §4/§7.2）：BC 报表避开达人出单 :00–:14、:30–:44；
-- Shop Analytics（batch_performance 补 handle）避开评论同步 00:35–02:35。
do $$
declare
  url text := 'https://project--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app/api/public/hooks/gmv-api-daily-cron';
begin
  if exists (select 1 from cron.job where jobname = 'gmv-api-daily') then
    perform cron.unschedule('gmv-api-daily');
  end if;
  perform cron.schedule('gmv-api-daily', '15-28,45-58 19-21 * * *',
    format('select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-key'',public.get_gmv_cron_secret()), body := ''{}''::jsonb, timeout_milliseconds := 60000);', url));
end $$;
