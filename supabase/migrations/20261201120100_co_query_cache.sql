-- 达人出单读取缓存（1201.418）：co_query2 全站点 7 天约 2 秒；同一区间在数据没变时直接返回上次结果。
-- 失效条件：任一广告户同步完成（co_state.last_ok_at）、补达人名（co_vid.checked_at）、自有账号同步（co_own_accounts.synced_at）
-- 晚于缓存时间；或缓存超过 30 分钟（SKU 对照 / VID 登记 / 达人归属每晚更新，最多晚 30 分钟反映）。
create table if not exists public.co_query_cache (
  d_start date not null,
  d_end date not null,
  site_key text not null,
  built_at timestamptz not null default now(),
  data jsonb not null,
  primary key (d_start, d_end, site_key)
);
alter table public.co_query_cache enable row level security;
revoke all on public.co_query_cache from anon, authenticated;

create or replace function public.co_query_cached(p_start date, p_end date, p_countries text[])
returns jsonb
language plpgsql
volatile
set search_path = public
as $$
declare
  k text := coalesce(array_to_string(array(select unnest(p_countries) order by 1), ','), '*');
  fresh timestamptz;
  v jsonb;
begin
  select greatest(
    coalesce((select max(last_ok_at) from public.co_state), 'epoch'),
    coalesce((select max(checked_at) from public.co_vid), 'epoch'),
    coalesce((select max(synced_at) from public.co_own_accounts), 'epoch')
  ) into fresh;
  select c.data into v from public.co_query_cache c
  where c.d_start = p_start and c.d_end = p_end and c.site_key = k
    and c.built_at > fresh and c.built_at > now() - interval '30 minutes';
  if v is not null then
    return v;
  end if;
  v := public.co_query2(p_start, p_end, p_countries);
  insert into public.co_query_cache (d_start, d_end, site_key, built_at, data)
  values (p_start, p_end, k, now(), v)
  on conflict (d_start, d_end, site_key) do update set built_at = excluded.built_at, data = excluded.data;
  delete from public.co_query_cache where built_at < now() - interval '1 day';
  return v;
end;
$$;
revoke all on function public.co_query_cached(date, date, text[]) from public, anon, authenticated;
grant execute on function public.co_query_cached(date, date, text[]) to service_role;
