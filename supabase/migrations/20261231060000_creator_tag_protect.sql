-- 归因标签区分保护期内 / 外（1231.859，负责人 2026-12-31）。只改快照函数，不改归因结果；跑完次日 07:40 中转换新后生效。
-- 每个达人多一个可选的第 5 项 = 当前归因人的保护期：
--   "2027-03-24" 截止日（当天起不再保护，与归因引擎同口径）/ "off" 归因人已不负责该站点 / "none" 登记时不是站点负责人
-- 取自 creator_ownership.evidence.steps 里最后一条生效的「保护到 / 续到 / 无保护期」；「→ 无效」的登记不算。
--    例 maelrecos：… 2026-12-24 李汝华 再次互动（站点负责人）→ 保护期续到 2027-03-24 → "2027-03-24"
-- 有第 5 项而没换过人的，第 4 项（归因历史）为 null。旧版插件只读前 3～4 项，不受影响。
-- 回退：重跑 20261231030000_outreach_touch_label.sql 里的 creator_tag_snapshot。
create or replace function public.creator_tag_snapshot(p_site text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with duty as (
    select distinct s.staff_name from staff_site_permissions s, (select (now() at time zone 'Asia/Singapore')::date as d0) t
    where upper(s.country) = upper(p_site) and s.start_date <= t.d0 and (s.end_date is null or s.end_date >= t.d0)
  ), o as materialized (
    select lower(match_key) as h, owner_bd, transfer_count, evidence -> 'steps' as steps
    from creator_ownership
    where country = p_site and key_type = 'HANDLE'
  ), sx as materialized (
    select o.h, o.transfer_count, x.n, x.s
    from o, jsonb_array_elements_text(case when jsonb_typeof(o.steps) = 'array' then o.steps else '[]'::jsonb end) with ordinality as x(s, n)
  ), pt as (
    select distinct on (h) h, substring(s from '(?:保护到|续到) ([0-9]{4}-[0-9]{2}-[0-9]{2})') as d
    from sx where (s like '%保护到 %' or s like '%续到 %' or s like '%无保护期%') and s not like '%→ 无效%'
    order by h, n desc
  ), st as (
    select h, n, left(s, 10) as d,
           coalesce(substring(s from ' → 转给 (.+?)(?:，保护到 [0-9-]+|，无保护期)$'), substring(s from '^[0-9-]{10} (.+?) 首次接触')) as bd
    from sx where transfer_count > 0
  ), dd as (
    select distinct on (h, d) h, d, bd from st where bd is not null order by h, d, n desc
  ), lg as (
    select h, d, bd, lag(bd) over (partition by h order by d) as prev from dd
  ), hh as (
    select h, jsonb_agg(jsonb_build_array(bd, d) order by d) as hist
    from lg where prev is distinct from bd group by h having count(*) > 1
  ), s as (
    select handle as h, owner, nullif(tag, '') as tag from creator_360 where site = p_site
  ), t as (
    select handle as h, array_agg(tag order by created_at) as tags from creator_tags where site = p_site group by handle
  ), k as (
    select h from o union select h from s union select h from t
  )
  select jsonb_build_object(
    'site', p_site,
    'at', now(),
    'n', count(*),
    'c', coalesce(jsonb_object_agg(k.h, jsonb_build_array(
            o.owner_bd,
            s.owner,
            to_jsonb(array_remove(coalesce(t.tags, '{}') || array[s.tag], null))
          ) || case when o.owner_bd is null then '[]'::jsonb
                    else jsonb_build_array(hh.hist, case when o.owner_bd not in (select staff_name from duty) then 'off' else coalesce(pt.d, 'none') end) end), '{}'::jsonb)
  )
  from k
  left join o on o.h = k.h
  left join hh on hh.h = k.h
  left join pt on pt.h = k.h
  left join s on s.h = k.h
  left join t on t.h = k.h;
$$;
revoke all on function public.creator_tag_snapshot(text) from public, anon, authenticated;
grant execute on function public.creator_tag_snapshot(text) to service_role;
notify pgrst, 'reload schema';
