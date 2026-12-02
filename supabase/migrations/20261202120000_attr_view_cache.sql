-- 归因结果页结果缓存（1202.462）：未归因达人 12 个月趋势、无素材达人 —— 按相关月份最新快照 id 作签名，
-- 快照没变就直接返回上次结果（快照只在每晚 23:30 / 手动重算时变）。只给 Edge Function（service role）读写。
create table if not exists public.attr_view_cache (
  key text primary key,
  sig text not null,
  payload jsonb not null,
  built_at timestamptz not null default now()
);
alter table public.attr_view_cache enable row level security;
