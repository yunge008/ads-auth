-- 达人出单「归属同事」缓存（1201.442）：归属与归因同口径（1201.433）后，页面每次对全部 VID（7 天约 8,600 个）
-- 现算归因引擎，DB 段从约 3 秒涨到约 8 秒（负责人 12-01 实测）。按 月份 × 站点 × VID 缓存结果：
-- 1 小时内、且达人用户名/昵称未变时直接复用；否则重算并覆盖。白名单、登记等改动最多晚 1 小时反映到本页（归因快照不受影响）。
create table if not exists public.co_owner_cache (
  month text not null,
  site text not null,
  vid text not null,
  handle text,
  nick text,
  staff text,
  computed_at timestamptz not null default now(),
  primary key (month, site, vid)
);
alter table public.co_owner_cache enable row level security;
revoke all on public.co_owner_cache from anon, authenticated;

-- 一次取回本次涉及的缓存行（POST 传数组，不受 URL 长度与 1000 行上限影响）；只返回 1 小时内算的
create or replace function public.co_owner_cache_get(p_month text, p_keys text[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_array(c.site || '|' || c.vid, c.handle, c.nick, c.staff)), '[]'::jsonb)
  from public.co_owner_cache c
  where c.month = p_month
    and (c.site || '|' || c.vid) = any(p_keys)
    and c.computed_at > now() - interval '1 hour';
$$;
revoke all on function public.co_owner_cache_get(text, text[]) from public, anon, authenticated;
grant execute on function public.co_owner_cache_get(text, text[]) to service_role;
