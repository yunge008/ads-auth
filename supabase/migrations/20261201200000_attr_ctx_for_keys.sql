-- 达人出单归属与归因统一口径（1201.433）：一次取回「本次涉及的 VID / 达人名」所需的归因上下文，
-- 代替几百次 .in() 分批请求（POST 传数组，无 URL 长度限制；结果一个 JSON，不受 1000 行上限影响）。
-- 只给 service role（服务端路由 creator-orders）调用。可重复执行。
CREATE OR REPLACE FUNCTION public.attr_ctx_for_keys(_vids text[], _names text[])
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $$
  SELECT jsonb_build_object(
    'svm', (SELECT coalesce(jsonb_agg(jsonb_build_array(country, staff_name, vid, source_type)), '[]'::jsonb)
            FROM public.staff_vid_map WHERE vid = ANY(_vids)),
    'reg', (SELECT coalesce(jsonb_agg(jsonb_build_array(vid, staff_name, role, register_date, country)), '[]'::jsonb)
            FROM public.creator_registry WHERE vid = ANY(_vids) AND vid <> ''),
    'posted', (SELECT coalesce(jsonb_agg(jsonb_build_array(vid::text, posted_local)), '[]'::jsonb)
               FROM public.co_vid
               WHERE vid = ANY(ARRAY(SELECT x::bigint FROM unnest(_vids) x WHERE x ~ '^[0-9]{1,19}$'))  -- 转数字才能走索引
                 AND posted_local IS NOT NULL),
    'own', (SELECT coalesce(jsonb_agg(jsonb_build_array(key_type, match_key, owner_bd, country)), '[]'::jsonb)
            FROM public.creator_ownership WHERE match_key = ANY(_names)),
    'alias', (SELECT coalesce(jsonb_agg(jsonb_build_array(alias_norm, bd_name, country, source)), '[]'::jsonb)
              FROM public.creator_alias WHERE alias_norm = ANY(_names)),
    -- 动作时间线：同一 (同事, 站点, 昵称, 用户名, 日期) 去重后返回（一周约 3.5 万行登记 → 大幅缩小）
    'acts', (SELECT coalesce(jsonb_agg(jsonb_build_array(staff_name, country, nickname_norm, handle_norm, d, NULL)), '[]'::jsonb)
             FROM (SELECT DISTINCT staff_name, country, nickname_norm, handle_norm, coalesce(register_date, sample_date) AS d
                   FROM public.creator_registry
                   WHERE (nickname_norm = ANY(_names) OR handle_norm = ANY(_names)) AND coalesce(register_date, sample_date) IS NOT NULL) a)
  );
$$;
REVOKE ALL ON FUNCTION public.attr_ctx_for_keys(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attr_ctx_for_keys(text[], text[]) TO service_role;
