-- 未归因达人按月预汇总（1203.471）：原来每次打开页面都在 Edge Function 里汇总 12 个月几万行
-- → 超时 / HTTP 546 计算资源不足。改为：每个快照算一次「(站点, 归一化昵称) → GMV」存进小表，
-- 页面只做一次轻量 SQL 汇总。口径与 attribution_run_unmatched_by_creator_json 相同（bucket = UNMATCHED）。
create table if not exists public.attr_unmatched_month (
  run_id uuid not null,
  month text not null,
  country text not null,
  name_norm text not null,
  account_name text,
  gmv_usd numeric not null,
  primary key (run_id, country, name_norm)
);
create index if not exists attr_unmatched_month_month on public.attr_unmatched_month (month);
alter table public.attr_unmatched_month enable row level security;

-- 给某快照填一次（已填过直接返回 0）；同月旧快照的汇总顺带删掉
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
  insert into public.attr_unmatched_month (run_id, month, country, name_norm, account_name, gmv_usd)
  select _run_id, _month, r.country,
         public.attribution_norm_name(r.account_name),
         (array_agg(r.account_name order by r.gmv_usd desc))[1],
         sum(r.gmv_usd)
  from public.attribution_run_rows r
  where r.run_id = _run_id
    and r.bucket = 'UNMATCHED'
    and public.attribution_norm_name(r.account_name) <> ''
  group by r.country, public.attribution_norm_name(r.account_name)
  having sum(r.gmv_usd) > 0
  on conflict do nothing;
  get diagnostics n = row_count;
  -- 空结果也留一行占位，避免每次都重算
  if n = 0 then
    insert into public.attr_unmatched_month (run_id, month, country, name_norm, account_name, gmv_usd)
    values (_run_id, _month, '', '', null, 0) on conflict do nothing;
  end if;
  delete from public.attr_unmatched_month where month = _month and run_id <> _run_id;
  return n;
end;
$$;

-- 多个月汇总：每月取最新 READY 快照；返回 { months_ready: [...], months_missing: [...], rows: [{country, name_norm, account_name, by_month}] }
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
           jsonb_object_agg(u.month, round(u.gmv_usd, 2)) as by_month
    from public.attr_unmatched_month u
    join ready r on r.id = u.run_id
    where u.name_norm <> ''
    group by u.country, u.name_norm
  )
  select jsonb_build_object(
    'months_ready', (select coalesce(jsonb_agg(month), '[]'::jsonb) from ready),
    'runs_unfilled', (select coalesce(jsonb_agg(jsonb_build_object('month', r.month, 'id', r.id)), '[]'::jsonb)
                      from runs r where not exists (select 1 from ready x where x.id = r.id)),
    'rows', (select coalesce(jsonb_agg(to_jsonb(agg)), '[]'::jsonb) from agg)
  );
$$;

revoke all on function public.attr_unmatched_fill(uuid) from public, anon, authenticated;
revoke all on function public.attr_unmatched_trend(text[]) from public, anon, authenticated;
grant execute on function public.attr_unmatched_fill(uuid) to service_role;
grant execute on function public.attr_unmatched_trend(text[]) to service_role;
