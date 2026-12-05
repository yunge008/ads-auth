-- 1205.570（阶段 B，负责人 2026-12-04 定「新月份默认接口」；12-05 11 月全站切接口后实施）
-- **变更**：attribution_source_mode 没有记录的 站点×月，2026-12 起默认来源 = api（原来一律默认 excel）；2026-11 及以前仍默认 excel（11 月已用 attribution_set_source 显式切换）。
-- 效果：每晚 gmv-api-daily 生成的接口上传在 12 月起直接 READY，Excel 补传自动 STANDBY（只作校对）；某站某月要退回 Excel：
--   select public.attribution_set_source('PH', '2026-12', 'excel', 'yunge');
-- 回退本文件：把 _default 那行改回 'excel' 再跑一次（已显式切换的站点×月不受影响）。
CREATE OR REPLACE FUNCTION public.ad_uploads_source_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _mode text;
  _default text := CASE WHEN NEW.month >= '2026-12' THEN 'api' ELSE 'excel' END;
BEGIN
  IF NEW.status = 'READY' THEN
    SELECT m.source INTO _mode FROM public.attribution_source_mode m
     WHERE m.country = NEW.country AND m.month = NEW.month;
    IF coalesce(NEW.source, 'excel') <> coalesce(_mode, _default) THEN
      NEW.status := 'STANDBY';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 已经生成的 12 月接口上传（STANDBY）立即按新默认生效，不必等今晚
UPDATE public.ad_uploads SET status = 'READY'
 WHERE month >= '2026-12' AND source = 'api' AND status = 'STANDBY'
   AND NOT EXISTS (SELECT 1 FROM public.attribution_source_mode m WHERE m.country = ad_uploads.country AND m.month = ad_uploads.month);

SELECT country, month, source, status FROM public.ad_uploads WHERE month >= '2026-12' ORDER BY country, source;
