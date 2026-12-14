-- 达人出单页 SKU 表：每个 PID 主图缓存（1214.614）
-- 来源 Get Product `/product/202309/products/{id}` main_images[0]：thumb = 300×300 缩略图，url = 原图。
-- 实测（2026-12-14 PH）地址无 x-expires、去掉参数也能打开 → 视为长期有效；30 天重查一次，失败 1 天后重试。
-- 规模：co_daily 2026-09-02～12-14 共 2,304 个 站点×PID，每行约 0.4KB → 约 1MB。
create table if not exists public.co_pid_img (
  country    text not null,
  pid        text not null,
  thumb      text,
  url        text,
  checked_at timestamptz not null default now(),
  error      text,
  primary key (country, pid)
);
alter table public.co_pid_img enable row level security;
