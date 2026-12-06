-- 未归因达人：近 30 天日 GMV + 用户名↔昵称别名（1206.589）
-- 背景：11 月起归因切到接口来源（source=api），达人名从「昵称」变成「用户名」，
-- attr_unmatched_month 按 (站点, 归一化名字) 串月份 → 同一达人 4–10 月（昵称）与 11 月起（用户名）断成两行。
-- 本文件只新增两个只读函数，不改任何表与归因结果。

-- ① 近 30 天日 GMV：co_daily（GMV Max 日报，gmv_c = 美元分）按 VID 汇总，
--    VID → 达人名 取窗口内各月最新 READY 快照里 bucket = UNMATCHED 的行（与「未归因达人」GMV 列同一批 VID）。
--    返回 { coverage: {站点: 窗口内 co_daily 最早日期}, rows: [{country, name_norm, days: {日期: GMV}}] }
create or replace function public.attr_unmatched_daily(_start date, _end date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
set statement_timeout = '60s'
as $$
declare
  _runs uuid[];
  _out jsonb;
begin
  -- 先取快照 id 再查：写成 join 时规划器走错索引，实测 >3 秒；用 id 数组全站约 2.7 秒
  select coalesce(array_agg(id), '{}') into _runs from (
    select distinct on (r.month) r.id
    from public.attribution_runs r
    where r.status = 'READY'
      and r.month in (select distinct to_char(g, 'YYYY-MM') from generate_series(_start, _end, interval '1 day') g)
    order by r.month, r.finished_at desc nulls last
  ) t;
  with v as materialized (
    select distinct on (x.country, x.vid) x.country, x.vid::bigint as vid, public.attribution_norm_name(x.account_name) as nn
    from public.attribution_run_rows x
    where x.run_id = any(_runs) and x.bucket = 'UNMATCHED' and x.vid ~ '^\d{1,19}$'
    order by x.country, x.vid, x.month desc
  ),
  d as materialized (
    select c.country, c.vid, c.stat_date, sum(c.gmv_c) / 100.0 as g
    from public.co_daily c
    where c.stat_date between _start and _end
    group by 1, 2, 3
  ),
  cov as (
    -- 站点在窗口内最早有日报的日期（窗口前就有 → 等于窗口第一天）；只扫窗口，不扫全表
    select country, min(stat_date) as mn from d group by country
  ),
  j as (
    select v.country, v.nn, d.stat_date, round(sum(d.g), 2) as g
    from d join v on v.country = d.country and v.vid = d.vid
    where v.nn <> ''
    group by 1, 2, 3
    having sum(d.g) > 0
  ),
  agg as (
    select country, nn as name_norm, jsonb_object_agg(to_char(stat_date, 'YYYY-MM-DD'), g) as days
    from j group by 1, 2
  )
  select jsonb_build_object(
    'coverage', (select coalesce(jsonb_object_agg(country, to_char(mn, 'YYYY-MM-DD')), '{}'::jsonb) from cov),
    'rows', (select coalesce(jsonb_agg(to_jsonb(agg)), '[]'::jsonb) from agg)
  ) into _out;
  return _out;
end;
$$;

-- ② 用户名 ↔ 昵称别名：co_vid 里同一 VID 同时有用户名和昵称 → 一对。
--    只返回成对的去重结果（约几千行）；「一个昵称对多个用户名」的歧义在 Edge Function 里判（不合并）。
create or replace function public.attr_unmatched_aliases()
returns table (country text, handle_norm text, nickname_norm text)
language sql
stable
security definer
set search_path = public
set statement_timeout = '30s'
as $$
  select distinct v.country,
         ltrim(public.attribution_norm_name(v.handle), '@'),
         public.attribution_norm_name(v.nickname)
  from public.co_vid v
  where coalesce(v.handle, '') <> '' and coalesce(v.nickname, '') <> ''
    and public.attribution_norm_name(v.nickname) <> ''
    and ltrim(public.attribution_norm_name(v.handle), '@') <> public.attribution_norm_name(v.nickname);
$$;

revoke all on function public.attr_unmatched_daily(date, date) from public, anon, authenticated;
revoke all on function public.attr_unmatched_aliases() from public, anon, authenticated;
grant execute on function public.attr_unmatched_daily(date, date) to service_role;
grant execute on function public.attr_unmatched_aliases() to service_role;
