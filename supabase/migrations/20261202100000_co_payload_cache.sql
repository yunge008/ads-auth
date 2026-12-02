-- 达人出单「整页结果缓存」（1202.454）：服务端把算好的整份返回体（已含归属同事、已打包）存一份，
-- 打开页面时原样返回，不再现算归属 / 重新打包；页面随后视新旧决定是否再取最新全量。
-- 只给服务端路由（service role）读写；RLS 开、无策略。每个（日期范围, 站点组合）只留最新一份。
create table if not exists public.co_payload_cache (
  d_start date not null,
  d_end date not null,
  site_key text not null default '',
  built_at timestamptz not null default now(),
  payload text not null,
  primary key (d_start, d_end, site_key)
);
alter table public.co_payload_cache enable row level security;
-- 清理：只留 2 天内的（日期范围会随「今天」滚动，旧范围不再被读）
delete from public.co_payload_cache where built_at < now() - interval '2 days';
