-- 达人出单页头像（1209.595）：
-- ① co_vid.open_id：Shop 视频列表返回的 creator.open_id（同一店铺应用内有效），用来查达人资料拿头像
-- ② co_avatar：头像地址缓存（TikTok 签名地址约 48 小时过期，expires_at 取自 x-expires）
-- 封面 / 视频直链只有 6 小时有效，不落库，页面按需现取。
alter table public.co_vid add column if not exists open_id text;

create table if not exists public.co_avatar (
  country    text not null,
  open_id    text not null,
  url        text,
  expires_at timestamptz,
  checked_at timestamptz not null default now(),
  primary key (country, open_id)
);
alter table public.co_avatar enable row level security;
