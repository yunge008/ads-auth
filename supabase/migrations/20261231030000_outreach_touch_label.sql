-- 插件标签改版（1231.856，负责人 2026-12-31）。先跑本文件，再部署 creator-tags。
-- ① 群发记录加「群发标签」：这一批叫什么，默认 = 任务包名 / Excel 文件名。
alter table public.outreach_touches add column if not exists label text;

-- ② 标签快照每个达人多一个可选的第 4 项 = 归因历史 [[同事, 起始日], …]（日期升序），只有换过人的才有。
--    取自 creator_ownership.evidence.steps（归因引擎同步达人登记时写的判定过程）：「首次接触」一条 + 每条「→ 转给」。
--    例 steps：2026-01-21 阿木 首次接触（…） / 2026-09-02 李汝华 登记（阿木 保护期已过） → 转给 李汝华，保护到 2026-12-01
--       → [["阿木","2026-01-21"],["李汝华","2026-09-02"]]，插件显示 阿木 2026-01-21 ~ 2026-09-01、李汝华 2026-09-02 ~ 至今。
--    同一天转手的只留当天最后一个人；合并后只剩一个同事的不返回。旧版插件只读前 3 项，不受影响。
-- 回退：重跑 20261214130000_creator_tags.sql 里的 creator_tag_snapshot；label 列留着不影响。
create or replace function public.creator_tag_snapshot(p_site text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with o as materialized (
    select lower(match_key) as h, owner_bd, case when transfer_count > 0 then evidence -> 'steps' end as steps
    from creator_ownership
    where country = p_site and key_type = 'HANDLE'
  ), st as (
    select o.h, x.n, left(x.s, 10) as d,
           coalesce(substring(x.s from ' → 转给 (.+?)(?:，保护到 [0-9-]+|，无保护期)$'), substring(x.s from '^[0-9-]{10} (.+?) 首次接触')) as bd
    from o, jsonb_array_elements_text(o.steps) with ordinality as x(s, n)
    where jsonb_typeof(o.steps) = 'array'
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
          ) || case when hh.hist is null then '[]'::jsonb else jsonb_build_array(hh.hist) end), '{}'::jsonb)
  )
  from k
  left join o on o.h = k.h
  left join hh on hh.h = k.h
  left join s on s.h = k.h
  left join t on t.h = k.h;
$$;
revoke all on function public.creator_tag_snapshot(text) from public, anon, authenticated;
grant execute on function public.creator_tag_snapshot(text) to service_role;
notify pgrst, 'reload schema';
