-- 未归因达人按用户名串月份（1206.591，负责人 12-06「给昵称挂用户名」）
-- 20261206170000 只靠 co_vid 里「同一 VID 有用户名+昵称」配对，co_vid 多数 VID 没存昵称 → 11 月 552 个达人只接上 143 个。
-- 改为：每行按 VID 查 co_vid.handle，有就用用户名当键（Excel 月份的昵称行也挂到用户名上），没有才退回昵称。
-- 例：4–10 月 Excel 行「Win Family (ICE2)」VID 7xxx → co_vid.handle = wincenter_ice2 → 与 11 月接口行同一键。
-- 「Win family (Mookda)」的 VID 分属 winfamily_mookda01 / _02 → 按 VID 各归各的，不再算两遍。
-- 负责人 12-06 又定：列表与所选月份 = 未归因 GMV；悬停里其他月份 = 达人全部 GMV（不分是否归因）→ 预汇总加 gmv_all，存当月所有达人。
-- 只改未归因达人列表的预汇总，不改归因结果。执行后清空预汇总表，页面打开时自动逐月重填。

alter table public.attr_unmatched_month add column if not exists gmv_all numeric not null default 0;

-- VID 文本 → bigint（非数字或超出范围给 null，避免强转报错）
create or replace function public.attr_vid_bigint(_v text)
returns bigint
language sql
immutable
parallel safe
as $$
  select case when _v ~ '^\d{1,18}$' or _v ~ '^[1-8]\d{18}$' then _v::bigint end;
$$;

create or replace function public.attr_unmatched_fill(_run_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '300s'
as $$
declare
  _month text;
  n integer;
begin
  select month into _month from public.attribution_runs where id = _run_id;
  if _month is null then return 0; end if;
  if exists (select 1 from public.attr_unmatched_month where run_id = _run_id) then return 0; end if;
  insert into public.attr_unmatched_month (run_id, month, country, name_norm, account_name, gmv_usd, gmv_all)
  select _run_id, _month, x.country, x.nn,
         (array_agg(x.account_name order by x.gmv_usd desc))[1],
         coalesce(sum(x.gmv_usd) filter (where x.bucket = 'UNMATCHED'), 0),
         sum(x.gmv_usd)
  from (
    select r.country, r.account_name, r.gmv_usd, r.bucket,
           coalesce(nullif(ltrim(public.attribution_norm_name(v.handle), '@'), ''), public.attribution_norm_name(r.account_name)) as nn
    from public.attribution_run_rows r
    left join public.co_vid v on v.vid = public.attr_vid_bigint(r.vid)
    where r.run_id = _run_id
  ) x
  where x.nn <> ''
  group by x.country, x.nn
  having sum(x.gmv_usd) > 0
  on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then
    insert into public.attr_unmatched_month (run_id, month, country, name_norm, account_name, gmv_usd, gmv_all)
    values (_run_id, _month, '', '', null, 0, 0) on conflict do nothing;
  end if;
  delete from public.attr_unmatched_month where month = _month and run_id <> _run_id;
  return n;
end;
$$;

-- 汇总多返回 names（各月出现过的达人名，新月份在前）与 all_month（每月全部 GMV）
create or replace function public.attr_unmatched_trend(_months text[])
returns jsonb
language sql
stable
security definer
set search_path = public
set statement_timeout = '60s'
as $$
  with runs as (
    select distinct on (month) id, month
    from public.attribution_runs
    where status = 'READY' and month = any(_months)
    order by month, finished_at desc nulls last
  ),
  ready as (
    select r.month, r.id from runs r
    where exists (select 1 from public.attr_unmatched_month u where u.run_id = r.id)
  ),
  agg as (
    select u.country, u.name_norm,
           (array_agg(u.account_name order by u.gmv_usd desc))[1] as account_name,
           to_jsonb(array_agg(u.account_name order by u.month desc) filter (where u.account_name is not null)) as names,
           jsonb_object_agg(u.month, round(u.gmv_usd, 2)) as by_month,
           jsonb_object_agg(u.month, round(u.gmv_all, 2)) as all_month
    from public.attr_unmatched_month u
    join ready r on r.id = u.run_id
    where u.name_norm <> ''
    group by u.country, u.name_norm
    having bool_or(u.gmv_usd > 0)   -- 只返回 12 个月里至少一个月未归因的达人
  )
  select jsonb_build_object(
    'months_ready', (select coalesce(jsonb_agg(month), '[]'::jsonb) from ready),
    'runs_unfilled', (select coalesce(jsonb_agg(jsonb_build_object('month', r.month, 'id', r.id)), '[]'::jsonb)
                      from runs r where not exists (select 1 from ready x where x.id = r.id)),
    'rows', (select coalesce(jsonb_agg(to_jsonb(agg)), '[]'::jsonb) from agg)
  );
$$;

-- 近 30 天日 GMV：达人全部 GMV（不分是否归因）；键与上面一致（VID 有用户名就用用户名）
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
  select coalesce(array_agg(id), '{}') into _runs from (
    select distinct on (r.month) r.id
    from public.attribution_runs r
    where r.status = 'READY'
      and r.month in (select distinct to_char(g, 'YYYY-MM') from generate_series(_start, _end, interval '1 day') g)
    order by r.month, r.finished_at desc nulls last
  ) t;
  with v0 as materialized (
    select distinct on (x.country, x.vid) x.country, public.attr_vid_bigint(x.vid) as vid, public.attribution_norm_name(x.account_name) as nn0
    from public.attribution_run_rows x
    where x.run_id = any(_runs) and public.attr_vid_bigint(x.vid) is not null
    order by x.country, x.vid, x.month desc
  ),
  v as materialized (
    select v0.country, v0.vid,
           coalesce(nullif(ltrim(public.attribution_norm_name(c.handle), '@'), ''), v0.nn0) as nn
    from v0 left join public.co_vid c on c.vid = v0.vid
  ),
  d as materialized (
    select c.country, c.vid, c.stat_date, sum(c.gmv_c) / 100.0 as g
    from public.co_daily c
    where c.stat_date between _start and _end
    group by 1, 2, 3
  ),
  cov as (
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

revoke all on function public.attr_vid_bigint(text) from public, anon, authenticated;
grant execute on function public.attr_vid_bigint(text) to service_role;
revoke all on function public.attr_unmatched_daily(date, date) from public, anon, authenticated;
grant execute on function public.attr_unmatched_daily(date, date) to service_role;

-- 旧键的预汇总全部作废，页面打开时按新键逐月重填（每次请求补 90 秒，页面自动续调）
truncate public.attr_unmatched_month;
